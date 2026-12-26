# DashABC Community Faucet

A testnet DASH faucet for the practical steps of [DashABC](https://dashabc.page/).
Testnet DASH (tDASH) has no monetary value.

The faucet runs on the Cloudflare Workers free plan: no own server, node or
indexer. The site (GitHub Pages) calls this Worker; the Worker forwards every
financial operation to one Durable Object, which keeps the ledger in SQLite and
signs payouts with an isolated testnet hot wallet.

```
dashabc.page/faucet/ (GitHub Pages, static)
   │  GET /api/status, POST /api/claim (+ Turnstile token), GET /api/claim/:id
   ▼
Worker (src/index.ts)        CORS, body checks, Turnstile siteverify, admin pause
   │  RPC
   ▼
FaucetObject (Durable Object, SQLite)   one global instance, every call serialized
   ├─ Ledger (src/ledger.ts)    budgets, limits, claims, reserved coins, contributions
   ├─ Faucet (src/faucet.ts)    claim / poll orchestration, circuit breaker
   ├─ dash.ts                   addresses, WIF, P2PKH signing (noble)
   └─ chain.ts ──► Insight (dash.org)  UTXOs, transactions, broadcast
               └─► Dashscan (pshenmic) address history with input addresses
Cron, every 5 min ──► poll: settle payouts, resend unclear ones, refresh balance, count contributions
```

## How it works

**Claim.** The Worker verifies the Turnstile token with Cloudflare (the
client's word is never trusted), then the Durable Object:

1. checks the kill switch and the circuit breaker;
2. accepts only testnet addresses (mainnet, invalid and the faucet's own addresses are refused);
3. answers a repeated `Idempotency-Key` with the existing claim;
4. checks the 24 hour cooldown of the address;
5. in one SQLite transaction checks the IP and subnet limits (stored as keyed
   hashes with a random salt, never as IP addresses), the hourly and the
   absolute daily limit, and takes the payout from the budgets;
6. selects coins, signs, **stores the signed bytes**, then broadcasts.

An unclear broadcast (timeout, 5xx) is resolved by asking Insight for the
transaction and sending the **same bytes** again; the faucet never creates a
second payout for a claim. If the network rejects the very first broadcast,
right after signing, nothing was paid, and the coins and the budget are
released. A rejection of a retry, or one after a restart, does not prove that,
because the payout may already be mined. The claim then stays pending.

If the explorer still does not know a payout after an hour, nobody can say
whether the visitor was paid. The claim ends as `unknown`: its budget stays
spent, the address keeps its cooldown, and the statistics do not count it as
paid. Its coins are free again 30 minutes later. If they were spent after all,
the network refuses the next payout that uses them.

**Budgets.** All amounts are integer duffs.

| Budget | Default | Resets |
|---|---|---|
| Free daily budget | 10 tDASH | at 00:00 UTC |
| Community pool (contributions) | grows with contributions | never |
| Matched pool (Patternity matching) | grows with matching | never |
| Sponsored pool (future payment service) | 0 | never |
| Hourly limit, all budgets together | 2 tDASH | every hour |
| Absolute daily limit, all budgets together | 30 tDASH | at 00:00 UTC |

A payout is taken from the free budget first, then from the pools. However
large the pools, the hourly and absolute daily limits hold, and the wallet can
only pay what it holds: when its balance is short the faucet reports
`low_balance` and refuses claims.

**Community contributions.** Anyone may send testnet coins to the contribution
address (the hot wallet address). The cron counts an incoming output once its
block is ChainLocked (or 6 blocks deep), exactly once per `txid:vout`, after
cross-checking the amount with a second data source. Transactions with an
input from the hot wallet (payouts and change) or from a `RESERVE_ADDRESSES`
entry (refills) are internal and never count. A transaction waits until the
explorer lists every sender, except withdrawals from Platform and block rewards,
which have none.

**Matching.** With multiplier 5, a 1 tDASH contribution adds 1 tDASH to the
community pool and up to 4 tDASH to the matched pool, limited by the separate
matching budget (default 200 tDASH), a cap per transaction (20 tDASH) and a
minimum contribution (0.1 tDASH). Coins sent straight back from an address with
an earlier claim are counted but not matched. Coins forwarded through a new
address or withdrawn from Platform are still matched, so the matching budget is
what limits recycling. Matching moves no coins: it raises the allowance, the
coins come from the hot wallet, which Patternity refills from the reserve.

**Circuit breaker.** Three data source failures in a row pause claims for
10 minutes; the next successful poll lifts the pause earlier. Dashscan only
lists contributions, so an outage there pauses nothing. The poll reads the
100 newest transactions of the wallet, so a contribution is missed if 100 others
follow it before Dashscan is back.

**Settling.** A minute after a payout the Durable Object's alarm checks it, and
keeps checking every minute while payouts settle, so the page shows
"confirmed" without waiting for the 5 minute cron. The coins of a confirmed
payout stay reserved for 30 more minutes, because an explorer that lags may
still list them as unspent.

**Refill alerts.** `/api/status` reports the average daily spend of the past
week, `runwayDays` (how long the hot wallet lasts at that rate) and
`refillWarning` (`low_balance`, or `low_runway` below `RUNWAY_WARN_DAYS`).
`.github/workflows/faucet-watch.yml` reads it hourly and fails, which makes
GitHub send an email, when a refill is due or the faucet is paused or degraded.
Turn it on with the repository variable `FAUCET_STATUS_URL`.

**Kill switch.** `FAUCET_PAUSED=true` in `wrangler.jsonc`, or
`POST /admin/pause` and `/admin/resume` with `Authorization: Bearer <ADMIN_TOKEN>`.
Without an `ADMIN_TOKEN` of at least 32 characters these routes answer 404.

**Future payment service.** `Ledger.creditExternal(ref, source, amount)` adds a
sponsored budget idempotently by reference. It is reachable only through the
Durable Object's RPC method `creditExternal`, for example from a future
Patternity Dash Payments Worker bound to this one. There is no HTTP route to it.

**Payout size.** 0.5 tDASH covers the guide's Platform steps several times over:
an Identity needs an asset lock of about 0.01-0.03 DASH (Patternity Treasury
uses at least 0.01 DASH and estimates the Identity fee at about 0.002 DASH), a
normal DPNS name about 0.003 DASH, and a token or a DashPay contact far less.
Contested names (short names from a-z, 0-1 and "-") cost much more and may need
a second claim.

## Wallet roles

| Role | Where the key lives | Purpose |
|---|---|---|
| Testnet Reserve | Patternity Treasury (Platform-ready HD wallet), never in Cloudflare | holds the 1000 tDASH, refills the hot wallet by hand |
| Faucet Hot Wallet | `HOT_WALLET_WIF` Worker secret only | pays claims; keep about one week of payouts in it (for example 50-100 tDASH) |
| Community Contributions | same address as the hot wallet | donations are spendable at once; they are told apart from refills and change by their inputs |

The Worker never sees the Treasury seed or the reserve keys and does not refill
itself. Label the reserve address and the hot wallet address in Treasury so
their balances are visible there; the faucet does not depend on Treasury at runtime.

## Deployment

Requirements: a Cloudflare account (free plan), Node.js 22.19 or newer for
Wrangler.

```bash
cd faucet
npm ci
npx wrangler login                     # or CLOUDFLARE_API_TOKEN in the environment

# 1. Hot wallet: the WIF goes to a file (mode 600), only the address is printed
npm run wallet:new
npx wrangler secret put HOT_WALLET_WIF < hot-wallet.wif
# keep an offline copy of hot-wallet.wif if you want, then delete it here

# 2. Turnstile: Cloudflare dashboard → Turnstile → Add widget,
#    hostname dashabc.page, mode Managed. Copy the secret key:
npx wrangler secret put TURNSTILE_SECRET

# 3. Admin token for the kill switch (32+ random characters)
openssl rand -hex 32 | npx wrangler secret put ADMIN_TOKEN

# 4. Set RESERVE_ADDRESSES in wrangler.jsonc to the Testnet Reserve address(es)
npx wrangler deploy                    # prints https://dashabc-faucet.<account>.workers.dev
```

Then, in the site repository:

1. `src/languages.json` → `faucet.api_url` = the Worker URL, `faucet.turnstile_site_key` = the widget's site key.
   Until both are set the guide does not link to the faucet.
2. Fund the hot wallet from the Testnet Reserve (the faucet's address is on the faucet page and in `/api/status`).
3. Within 5 minutes the cron reads the balance and the faucet becomes available.
4. Set the repository variable `FAUCET_STATUS_URL` to `<worker URL>/api/status` for the hourly refill alert.

**Custom domain `faucet.dashabc.page`.** Possible once the `dashabc.page` zone
is on Cloudflare: uncomment `routes` in `wrangler.jsonc` and deploy. Until then
use the `workers.dev` URL. Nothing in this repository changes DNS.

**CI.** `.github/workflows/faucet.yml` type-checks, tests and bundles on every
change to `faucet/`; on master it deploys when the repository secrets
`CLOUDFLARE_API_TOKEN` (permission: Workers Scripts Edit) and
`CLOUDFLARE_ACCOUNT_ID` exist. Worker secrets stay in Cloudflare, not in GitHub.

**Local development.** `cp .dev.vars.example .dev.vars`, fill in a testnet WIF,
`npm run dev`. Build the site against it with
`FAUCET_API_URL=http://localhost:8787 FAUCET_SITEKEY=1x00000000000000000000AA OUT_DIR=preview node scripts/build.mjs --html-only`
in the repository root and serve `preview/` on port 8080.

## Free plan limits (checked December 2026)

| Limit | Free plan | Faucet usage |
|---|---|---|
| Worker requests | 100,000/day | status polls every 60 s per open page, claims |
| Worker CPU | 10 ms per request | the Worker only checks input and Turnstile |
| Durable Object CPU | 30 s per request | signing runs here |
| Subrequests | 50 per request | a claim makes 2-4, up to 6 with retries; a poll usually stays below 35, but many unclear payouts or a contribution with many outputs can take it past 50 |
| DO SQLite rows written | 100,000/day | about 10 per claim, a few hundred per day for polls |
| DO storage | 5 GB | kilobytes |
| Cron Triggers | 5 per account | 1 |
| Turnstile | free, up to 20 widgets | 1 |

When a daily limit is exceeded, Cloudflare fails the requests until 00:00 UTC;
the faucet then answers with errors and recovers by itself.

## Tests

```bash
npm test                 # unit and mock tests: fake chain, real SQLite (sql.js)
NETWORK=1 npm test       # plus read-only checks against testnet Insight, Dashscan and Turnstile test keys
npm run typecheck
npm run build            # bundles for the Workers runtime (wrangler --dry-run)
```

The real-network tests spend nothing: the broadcast check sends a transaction
with a nonexistent input and expects a rejection. Signing is checked byte for
byte against dash-core-sdk.

## Credits and licenses

This directory is MIT licensed, like the site code. See [NOTICE.md](NOTICE.md).
