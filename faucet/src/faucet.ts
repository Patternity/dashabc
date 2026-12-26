// Use-case orchestration of the faucet. The Durable Object hosts one instance
// and serializes every call through `exclusive`, so two claims never select the
// same coins. The ledger, chain source and transaction builder are primitives.

import { ChainError, type ChainSource } from './chain'
import { duffsToDash, type Config } from './config'
import { buildPayout, decodeAddress, InsufficientFundsError, type HotKey, type Utxo } from './dash'
import { LimitError, nextReset, type Claim, type Ledger } from './ledger'

export type ErrorCode =
  | 'invalid_address' | 'mainnet_address' | 'own_address' | 'address_cooldown' | 'rate_limited'
  | 'hourly_limit' | 'daily_limit' | 'budget_exhausted' | 'idempotency_conflict'
  | 'paused' | 'degraded' | 'not_configured' | 'insufficient_balance' | 'broadcast_rejected' | 'not_found'

export class FaucetError extends Error {
  constructor (readonly code: ErrorCode, message: string, readonly retryAt?: number) {
    super(message)
  }
}

export interface ClaimView {
  id: string
  /** 'unknown': no explorer record after an hour, so nobody can say whether the payout happened */
  status: 'pending' | 'sent' | 'confirmed' | 'failed' | 'unknown'
  amount: number
  txid: string | null
  explorerUrl: string | null
  error: string | null
}

export type Availability = 'available' | 'paused' | 'degraded' | 'not_configured' | 'low_balance' | 'budget_exhausted' | 'hourly_limit'

export interface Deps {
  config: Config
  ledger: Ledger
  chain: ChainSource
  key: HotKey | null
  now: () => number
  newId: () => string
  /** Keyed hash, so the ledger never stores IP addresses */
  hashKey: (value: string) => Promise<string>
  /** Called after a payout was signed and sent; the Durable Object books a follow-up check */
  onPayout?: () => void
}

/** Rough upper bound of a payout fee, used to judge whether the hot wallet can pay */
const FEE_RESERVE = 10_000

export class Faucet {
  private queue: Promise<unknown> = Promise.resolve()

  constructor (private readonly deps: Deps) {}

  exclusive<T> (work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => undefined)
    return run
  }

  // --- claim -----------------------------------------------------------------

  async claim (input: { address: string, idem: string, ip: string }): Promise<ClaimView> {
    return await this.exclusive(async () => {
      const { config, ledger, now } = this.deps
      const key = this.requireKey()
      this.requireOpen()

      const address = input.address.trim()
      const decoded = decodeAddress(address)
      if (decoded == null) throw new FaucetError('invalid_address', 'This is not a valid Dash address')
      if (decoded.network !== 'testnet') throw new FaucetError('mainnet_address', 'This is a mainnet address. The faucet sends testnet coins only')
      if (address === key.address || config.reserveAddresses.includes(address)) throw new FaucetError('own_address', 'This address belongs to the faucet')

      const existing = ledger.claimByIdem(input.idem)
      if (existing != null) {
        if (existing.address !== address) throw new FaucetError('idempotency_conflict', 'This request key was used for another address')
        return this.view(existing)
      }

      const last = ledger.lastClaimAt(address)
      if (last != null && now() - last < config.addressCooldownMs) {
        throw new FaucetError('address_cooldown', 'This address has received coins recently', last + config.addressCooldownMs)
      }

      const rateKeys = [
        { key: await this.deps.hashKey(`ip:${input.ip}`), limit: config.ipDailyClaims },
        { key: await this.deps.hashKey(`net:${subnet(input.ip)}`), limit: config.subnetDailyClaims }
      ]

      let claim: Claim
      try {
        claim = ledger.reserve({ id: this.deps.newId(), idem: input.idem, address, now: now(), rateKeys })
      } catch (error) {
        if (error instanceof LimitError) {
          const retryAt = error.code === 'budget_exhausted' || error.code === 'daily_limit' ? nextReset(now()) : undefined
          throw new FaucetError(error.code, error.message, retryAt)
        }
        throw error
      }

      return await this.pay(claim, decoded, key)
    })
  }

  private async pay (claim: Claim, recipient: NonNullable<ReturnType<typeof decodeAddress>>, key: HotKey): Promise<ClaimView> {
    const { config, ledger, now } = this.deps

    let utxos: Utxo[]
    try {
      utxos = await this.spendable(key)
    } catch (error) {
      console.warn('utxo lookup failed:', (error as Error).message)
      ledger.release(claim.id, 'chain_unavailable', now())
      this.failure()
      throw new FaucetError('degraded', 'The testnet data source is not available, try again later')
    }

    let tx
    try {
      tx = buildPayout(utxos, recipient, claim.amount, key, config)
    } catch (error) {
      ledger.release(claim.id, 'insufficient_balance', now())
      ledger.set('operational_balance', utxos.reduce((sum, utxo) => sum + utxo.amount, 0))
      if (error instanceof InsufficientFundsError) throw new FaucetError('insufficient_balance', 'The faucet wallet is empty until it is refilled')
      throw error
    }

    ledger.markSigned(claim.id, tx, now())
    ledger.set('operational_balance', Math.max(0, utxos.reduce((sum, utxo) => sum + utxo.amount, 0) - claim.amount - tx.fee))

    await this.send(claim.id, tx.hex, tx.txid, true)
    this.deps.onPayout?.()
    return this.view(ledger.claim(claim.id)!)
  }

  /**
   * Broadcasts stored bytes. An unclear outcome is resolved by asking the
   * network for the transaction and sending the same bytes again, never by
   * creating a new payout. Only a refusal of the very first broadcast, right after
   * signing (`initial`), proves that nothing was paid. Later, "missing inputs"
   * can also mean that this payout was mined.
   */
  private async send (id: string, rawHex: string, txid: string, initial = false): Promise<void> {
    const { ledger, chain, now } = this.deps

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await chain.broadcast(rawHex)
        ledger.markBroadcast(id, now())
        this.success()
        return
      } catch (error) {
        if (!(error instanceof ChainError)) throw error
        ledger.markAttempt(id, now(), error.message)

        if (error.kind === 'rejected') {
          if (!initial || attempt > 0) break
          ledger.release(id, 'broadcast_rejected', now())
          throw new FaucetError('broadcast_rejected', 'The network rejected the payout, try again later')
        }

        const known = await chain.status(txid).catch(() => null)
        if (known != null) {
          ledger.markBroadcast(id, now())
          this.success()
          return
        }
      }
    }

    // Still unclear: keep the signed bytes; the next poll sends them again
    this.failure()
  }

  claimStatus (id: string): ClaimView {
    const claim = this.deps.ledger.claim(id)
    if (claim == null) throw new FaucetError('not_found', 'Unknown claim')
    return this.view(claim)
  }

  // --- periodic work ---------------------------------------------------------

  /** Cron: settles payouts, refreshes the balance and counts contributions */
  async poll (): Promise<{ settled: number, contributions: number, pending: number }> {
    return await this.exclusive(async () => {
      const { config, ledger, chain, now } = this.deps
      const key = this.deps.key
      let settled = 0
      let contributions = 0

      for (const claim of ledger.stale(now() - 5 * 60_000)) ledger.release(claim.id, 'interrupted', now())

      try {
        for (const claim of ledger.pending(20)) {
          if (claim.txid == null || claim.raw == null) continue
          const status = await chain.status(claim.txid)

          if (status != null && (status.confirmations > 0 || status.instantLocked)) {
            ledger.markConfirmed(claim.id, now())
            settled++
          } else if (status != null) {
            ledger.markBroadcast(claim.id, now())
            if (now() - claim.updatedAt > config.rebroadcastAfterMs) {
              await chain.broadcast(claim.raw).catch(() => undefined)
              ledger.markAttempt(claim.id, now(), null)
            }
          } else if (now() - claim.createdAt > config.abandonAfterMs) {
            // Neither a missing transaction nor a list of unspent coins proves that nobody was paid
            ledger.markUnknown(claim.id, now())
          } else {
            await this.send(claim.id, claim.raw, claim.txid).catch(() => undefined)
          }
        }

        if (key != null) {
          const utxos = await this.spendable(key)
          ledger.set('operational_balance', utxos.reduce((sum, utxo) => sum + utxo.amount, 0))
          ledger.set('balance_checked_at', now())
          try {
            contributions = await this.detectContributions(key)
          } catch (error) {
            // Payouts do not depend on counting contributions, so its data source must not pause them
            if (!(error instanceof ChainError)) throw error
            ledger.set('last_error', error.message)
          }
        }

        this.success()
      } catch (error) {
        if (!(error instanceof ChainError)) throw error
        console.warn('poll failed:', error.message)
        ledger.set('last_error', error.message)
        this.failure()
      }

      ledger.set('last_poll_at', now())
      ledger.prune(now())
      return { settled, contributions, pending: ledger.pending(100).length }
    })
  }

  /**
   * Incoming coins count as contributions once final (ChainLocked or deep).
   * Transactions with an input from the hot wallet (payouts and their change)
   * or from a reserve address (refills) are internal. Each amount is
   * cross-checked with a second data source before it raises the budget.
   */
  private async detectContributions (key: HotKey): Promise<number> {
    const { config, ledger, chain, now } = this.deps
    const internal = new Set([key.address, ...config.reserveAddresses])
    let counted = 0

    for (const tx of await chain.addressTransactions(key.address)) {
      if (counted >= 10) break
      if (!tx.chainLocked && tx.confirmations < config.finalConfirmations) continue
      // With a sender missing, a refill from the reserve could count as a contribution
      if (!tx.sendersListed) continue
      if (tx.inputAddresses.some(address => internal.has(address))) continue

      for (const output of tx.outputs) {
        if (output.address !== key.address || ledger.hasContribution(tx.txid, output.index)) continue

        const confirmed = (await chain.outputs(tx.txid))?.find(o => o.index === output.index)
        if (confirmed == null || confirmed.address !== key.address || confirmed.amount !== output.amount) continue

        if (ledger.recordContribution({ txid: tx.txid, vout: output.index, amount: output.amount, fromAddresses: tx.inputAddresses, now: now() }).recorded) {
          counted++
        }
      }
    }

    return counted
  }

  // --- administration --------------------------------------------------------

  async setPaused (paused: boolean): Promise<void> {
    await this.exclusive(async () => this.deps.ledger.set('paused', paused ? 1 : 0))
  }

  async creditExternal (ref: string, source: string, amount: number): Promise<boolean> {
    return await this.exclusive(async () => this.deps.ledger.creditExternal(ref, source, amount, this.deps.now()))
  }

  // --- status ----------------------------------------------------------------

  status (): Record<string, unknown> {
    const { config, ledger, now } = this.deps
    const usage = ledger.todayUsage(now())
    const pools = { community: ledger.num('pool_community'), matched: ledger.num('pool_matched'), sponsored: ledger.num('pool_sponsored') }
    const freeLeft = Math.max(0, config.freeDaily - usage.free)
    const balance = ledger.num('operational_balance')
    const runway = this.runway(balance)

    return {
      name: 'DashABC Community Faucet',
      network: config.network,
      availability: this.availability(freeLeft + pools.community + pools.matched + pools.sponsored, usage, balance),
      payout: config.payout,
      limits: {
        freeDaily: config.freeDaily,
        hourly: config.hourlyLimit,
        absoluteDaily: config.absoluteDaily,
        addressCooldownHours: config.addressCooldownMs / 3_600_000
      },
      matching: {
        multiplier: config.matchingMultiplier,
        budget: config.matchingBudget,
        remaining: Math.max(0, config.matchingBudget - ledger.num('matching_used')),
        capPerContribution: config.matchingCapPerTx,
        minContribution: config.minMatchedContribution
      },
      initialFunding: config.initialFunding,
      totalDistributed: ledger.num('total_distributed'),
      successfulClaims: ledger.num('claims_success'),
      communityContributions: ledger.num('contributions_total'),
      matchingContributions: ledger.num('matched_total'),
      sponsoredContributions: ledger.num('sponsored_total'),
      remaining: { free: freeLeft, community: pools.community, matched: pools.matched, sponsored: pools.sponsored },
      today: { used: usage.total, hourUsed: usage.hour },
      operationalBalance: balance,
      balanceCheckedAt: ledger.num('balance_checked_at') || null,
      avgDailySpend: runway.avgDailySpend,
      runwayDays: runway.days,
      refillWarning: runway.warning,
      contributionAddress: this.deps.key?.address ?? null,
      nextReset: nextReset(now()),
      explorerTxUrl: config.explorerTxUrl,
      payoutDash: duffsToDash(config.payout)
    }
  }

  /**
   * How long the hot wallet lasts at the past week's spend rate, so the
   * operator refills it from the reserve before it runs dry.
   */
  private runway (balance: number): { avgDailySpend: number, days: number | null, warning: 'low_balance' | 'low_runway' | null } {
    const { config, ledger, now } = this.deps
    const windowStart = Math.max(now() - 7 * 86_400_000, ledger.firstClaimAt() ?? now())
    const windowMs = Math.max(now() - windowStart, 86_400_000)
    const avgDailySpend = Math.round(ledger.outflowSince(windowStart) * 86_400_000 / windowMs)
    const days = avgDailySpend > 0 ? Math.floor(balance / avgDailySpend * 10) / 10 : null
    const warning = this.deps.key == null
      ? null
      : balance < config.payout + FEE_RESERVE ? 'low_balance' : days != null && days < config.runwayWarnDays ? 'low_runway' : null
    return { avgDailySpend, days, warning }
  }

  private availability (budgetLeft: number, usage: { total: number, hour: number }, balance: number): Availability {
    const { config, ledger, now } = this.deps
    if (this.deps.key == null) return 'not_configured'
    if (config.pausedByEnv || ledger.num('paused') === 1) return 'paused'
    if (ledger.num('breaker_open_until') > now()) return 'degraded'
    if (balance < config.payout + FEE_RESERVE) return 'low_balance'
    if (budgetLeft < config.payout || usage.total + config.payout > config.absoluteDaily) {
      return 'budget_exhausted'
    }
    if (usage.hour + config.payout > config.hourlyLimit) return 'hourly_limit'
    return 'available'
  }

  // --- helpers ---------------------------------------------------------------

  private requireKey (): HotKey {
    if (this.deps.key == null) throw new FaucetError('not_configured', 'The faucet wallet is not configured yet')
    return this.deps.key
  }

  private requireOpen (): void {
    const { config, ledger, now } = this.deps
    if (config.pausedByEnv || ledger.num('paused') === 1) throw new FaucetError('paused', 'The faucet is paused')
    const openUntil = ledger.num('breaker_open_until')
    if (openUntil > now()) throw new FaucetError('degraded', 'The faucet paused itself after data source errors', openUntil)
  }

  /** Confirmed coins plus unconfirmed change of the faucet's own transactions, minus coins of pending payouts */
  private async spendable (key: HotKey): Promise<Utxo[]> {
    const { ledger, chain } = this.deps
    const reserved = ledger.reservedOutpoints()
    const own = ledger.ownTxids()
    return (await chain.utxos(key.address))
      .filter(utxo => !reserved.has(`${utxo.txid}:${utxo.vout}`) && (utxo.confirmations > 0 || own.has(utxo.txid)))
  }

  // A successful call to the data sources closes the breaker: the faucet recovers on its own
  private success (): void {
    this.deps.ledger.set('breaker_failures', 0)
    this.deps.ledger.set('breaker_open_until', 0)
  }

  private failure (): void {
    const { config, ledger, now } = this.deps
    const failures = ledger.num('breaker_failures') + 1
    ledger.set('breaker_failures', failures)
    if (failures >= config.breakerThreshold) ledger.set('breaker_open_until', now() + config.breakerCooldownMs)
  }

  private view (claim: Claim): ClaimView {
    const status = claim.status === 'broadcast' ? 'sent' : claim.status === 'reserved' || claim.status === 'signed' ? 'pending' : claim.status
    return {
      id: claim.id,
      status,
      amount: claim.amount,
      txid: claim.status === 'failed' ? null : claim.txid,
      explorerUrl: claim.txid != null && claim.status !== 'failed' ? this.deps.config.explorerTxUrl.replace('{txid}', claim.txid) : null,
      error: claim.status === 'failed' ? claim.error : null
    }
  }
}

/** IPv4 /24 or IPv6 /48, the unit that rate limits per network apply to */
export function subnet (ip: string): string {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip.split('.').slice(0, 3).join('.') + '.0/24'
  if (ip.includes(':')) {
    const [head, tail = ''] = ip.split('::')
    const left = head === '' ? [] : head.split(':')
    const right = tail === '' ? [] : tail.split(':')
    const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
    return groups.slice(0, 3).map(group => group.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/48'
  }
  return ip
}
