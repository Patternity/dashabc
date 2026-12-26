# DashABC (Азбука Dash)

DashABC, in Russian Азбука Dash, is a beginner's guide to the Dash ecosystem
for readers with no technical background. It covers blockchain basics, wallets
and keys, Dash Core (InstantSend, ChainLocks, CoinJoin), mining, masternodes
and evonodes, Dash Platform (Identity, credits, DPNS names, data contracts,
tokens), DashPay, governance and Dash Evo Tool, followed by a step-by-step
practical start and a glossary.

| Language | Web | PDF |
|----------|-----|-----|
| English (default) | https://dashabc.page/ | [dashabc-en.pdf](https://dashabc.page/downloads/dashabc-en.pdf) |
| Russian | https://dashabc.page/ru/ | [dashabc-ru.pdf](https://dashabc.page/downloads/dashabc-ru.pdf) |
| Spanish (draft) | https://dashabc.page/es/ | [dashabc-es.pdf](https://dashabc.page/downloads/dashabc-es.pdf) |
| Portuguese, Brazil (draft) | https://dashabc.page/pt-br/ | [dashabc-pt-BR.pdf](https://dashabc.page/downloads/dashabc-pt-BR.pdf) |
| German (draft) | https://dashabc.page/de/ | [dashabc-de.pdf](https://dashabc.page/downloads/dashabc-de.pdf) |
| French (draft) | https://dashabc.page/fr/ | [dashabc-fr.pdf](https://dashabc.page/downloads/dashabc-fr.pdf) |
| Italian (draft) | https://dashabc.page/it/ | [dashabc-it.pdf](https://dashabc.page/downloads/dashabc-it.pdf) |
| Ukrainian (draft) | https://dashabc.page/uk/ | [dashabc-uk.pdf](https://dashabc.page/downloads/dashabc-uk.pdf) |

Draft translations were made with AI assistance and have not yet been
reviewed by native speakers; their pages say so. Corrections are welcome as
issues or pull requests.

## Credits

- Author and design: [VittoriaRaww](https://github.com/VittoriaRaww)
- Review, consultation and website: [LexxXell](https://github.com/LexxXell)

Edition: 2026-12-23. Figures such as rewards, fees, collateral and software
versions reflect the network state on that date.

## Structure

| Part | Topic |
|------|-------|
| Introduction | Reading routes, contents, ecosystem map |
| 1 | Basics: blockchain, coin, wallet, keys, UTXO |
| 2 | Dash Core: nodes, transactions, InstantSend, ChainLocks, CoinJoin |
| 3 | Mining |
| 4 | Masternodes and quorums |
| 5 | Evonodes, validators and Platform fees |
| 6 | Dash Platform: Identity, credits, names, contracts, dApps, tokens |
| 7 | DashPay, governance and Dash Evo Tool |
| 8 | Practice: getting started step by step |
| 9 | Glossary |
| Appendix | Evonode setup (node operators only) |

## Repository layout

```
src/languages.json          languages, URL paths, draft status, site and repository URLs, credits, analytics, faucet API
src/faucet.html             template of the Community Faucet page of each language
src/translations.json       English section fingerprints each translation was last updated against
src/layout.html             page template shared by all languages
src/i18n/<code>.json        interface strings per language
src/content/<code>.html     text of the guide per language
assets/css/style.css        screen and print styles
assets/js/main.js           sidebar contents, scroll tracking, menus
assets/js/faucet.js         Community Faucet page: claim form, Turnstile, contribution QR code, statistics
faucet/                     Community Faucet API: Cloudflare Worker and Durable Object, see faucet/README.md
assets/fonts/               self-hosted fonts and their licenses
assets/brand/               official Dash logo files and icons derived from them
assets/js/microbots.js      micro-Dash visitors (MicroMascot integration)
scripts/build.mjs           build script
scripts/translations.mjs    translation status and marking a translation up to date
scripts/sections.mjs        section fingerprints shared by both scripts
package.json                pinned build dependency (MicroMascot)
.github/workflows/pages.yml build on pull requests, publish from master
LICENSE                     MIT license for the site code
LICENSE-CONTENT             CC BY 4.0 license for the text and illustrations

dist/                       build output (generated, not committed)
```

## Building and publishing

GitHub Actions builds the site with `.github/workflows/pages.yml`. Generated
files are not committed.

- Pull request to `master`: the workflow builds the pages, PDFs and preview
  images and attaches them to the run as the `site` artifact for review.
- Push to `master` (including a merged pull request): the workflow builds the
  site and publishes it to GitHub Pages.

Local build, for checking changes before a pull request. Requires Node.js 18
or later and Google Chrome or Chromium:

```sh
npm ci                               # installs the pinned MicroMascot release
npm run build                        # pages, PDFs and preview images into dist/
npm run build:html                   # pages only
CHROME=chromium npm run build
python3 -m http.server 8000 --directory dist   # open http://127.0.0.1:8000/
```

The build copies MicroMascot from `node_modules` into
`dist/assets/vendor/micromascot-<version>/`, because the site has no bundler, and
adds content hashes to the stylesheet and script URLs so browsers never pair
new pages with cached old styles. It also writes `sitemap.xml` and `robots.txt`.

Every page carries a Content Security Policy. Browsers block a script, image or API from a new
outside address until `contentPolicy` in `scripts/build.mjs` allows it.

Serve `dist/` over HTTP: browsers do not run
the micro-Dash module from `file://` pages.

## Micro-Dashes and the cover grid

Small Dash logos with arms and legs occasionally visit decorative spaces:
the gaps above the dividers between parts (preferred), the rail above the
edition line on the cover, the space above the cover heading and the trailing
edge of the cover's Download PDF button. They never cover text or controls
and stay with the page while it scrolls. When the pointer comes close they
leave with one of four exits (running off into the distance, dissolving,
diving under the page or popping), and half of the strolls end the same way.
They stay off when the reader prefers reduced motion and do not appear in the
PDF or the preview image.

- Engine: [MicroMascot](https://github.com/Patternity/MicroMascot)
  `@patternity/micromascot@0.2.0` from npm, tarball SHA-256
  `c7c1a4324642cf65369b0fd3fced66bed6290c0955415e22322195e87857e697`.
  The version in `package.json` must
  match the vendor path imported by `assets/js/microbots.js`; the build checks
  this.
- Characters, places and timing: `assets/js/microbots.js` (`CONFIG`).
- Preview: open the page with `?microbots=preview` to trigger each visit and
  each exit from a small panel instead of waiting for the scheduler. Engine
  errors are logged to the console in this mode.

The cover grid follows the mouse and keeps drifting after it leaves. It is a
port of the EngiScrolls engineering grid and is disabled for touch input and
reduced motion.

## Translations

See [TRANSLATING.md](TRANSLATING.md). A new language needs one interface
strings file, one content file and an entry in `src/languages.json`.
`npm run translations` lists every translation and the sections whose
English original changed since it was last updated.

## Analytics

The site can count page views and PDF downloads with
[GoatCounter](https://www.goatcounter.com/), which sets no cookies and
collects no personal data, so it needs no consent banner. The count endpoint
is `analytics.goatcounter` in `src/languages.json`
(`https://dash-onboarding.goatcounter.com/count`); set it to an empty string
to turn analytics off.

- The counter script loads only on real visits, never while the build renders
  the PDF or the preview image.
- Every Download PDF link counts as the event `pdf-en`, `pdf-ru` and so on.
  Opening a PDF from a direct link is not counted.
- Visitors whose ad or tracker blockers stop the counter script are not
  counted, and the guide is openly licensed, so copies published elsewhere
  are not counted either: the numbers show only part of the readership.

## License

| What | License | File |
|------|---------|------|
| Text of the guide, illustrations and diagrams: `src/content/`, `src/i18n/`, and the pages and PDFs built from them | [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/) (CC BY 4.0) | [LICENSE-CONTENT](LICENSE-CONTENT) |
| Site code: `scripts/`, `assets/js/`, `assets/css/`, `src/layout.html`, `.github/` | MIT | [LICENSE](LICENSE) |
| Fonts, Dash logo files, MicroMascot | Their own licenses, see Third-party assets | |

You may copy, translate, adapt and republish the guide, including for
commercial use, if you credit the authors, link to the license and say what
you changed. Suggested attribution:

> "DashABC: A Complete Beginner's Guide" by VittoriaRaww and LexxXell (Patternity),
> https://dashabc.page/, licensed under CC BY 4.0.

## Third-party assets

- The Dash logo files in `assets/brand/` come from the official Dash brand
  assets (https://www.dash.org/brand-guidelines) and are used under the
  Creative Commons Attribution 4.0 International license. The PNG icons are
  rasterized from `dash-d-rounded-square.svg`. Dash is a trademark of its
  respective owner. This guide is independent and is not an official Dash
  publication.
- The micro-Dash characters are drawn from the same Dash logo paths with
  added arms and legs.
- MicroMascot is distributed under the MIT license; the license text is in
  `dist/assets/vendor/micromascot-<version>/` of the built site.
- Golos Text and JetBrains Mono are distributed under the SIL Open Font
  License 1.1. The license texts are in `assets/fonts/`.

## Community Faucet

The guide's practical steps use testnet coins. `faucet/` holds the DashABC
Community Faucet, a Cloudflare Worker that gives out testnet DASH, counts
community contributions and publishes its statistics; the site gets one faucet
page per language (`/faucet/`). Testnet DASH has no monetary value. Until
`faucet.api_url` and `faucet.turnstile_site_key` are set in
`src/languages.json`, the faucet page says it is not launched and the guide
does not link to it. Setup and design: [faucet/README.md](faucet/README.md).

## Dash Platform copy

The same source is also published to Dash Platform as `dashabc123.dash.site`, through
`.github/workflows/dash-platform.yml` (on a published release, or by hand) and
[dash-platform-deploy](https://github.com/Patternity/dash-platform-deploy). The two channels are
independent: GitHub Pages keeps its own workflow, and dash.site reads the guide from Dash Platform
in the visitor's browser, checking proofs and hashes, with no server of ours in between. The
short name `dashabc` is contested and goes through a masternode vote; once it is ours, the
`name` in `dash-platform-deploy.json` moves to it.

- `DASH_PLATFORM=1 node scripts/build.mjs --html-only` builds the Platform copy: the pages without
  PDFs and link-preview images, and PDF links that open the file (Chrome saves `download` links
  without asking the dash.site verifier).
- `dash-platform-deploy.json` keeps the PDFs off Platform: Platform stores their size and SHA-256,
  and the browser fetches them from dashabc.page and checks them. Storing them would cost about
  4 DASH every time they are rebuilt.
- The identity, the names and the deploy key come from a one-time run of
  [setup-identity](https://github.com/Patternity/dash-platform-deploy/tree/master/tools/setup-identity).
- The pages, all languages included, are about 0.5 MB once compressed: a first publish costs
  about 0.17 DASH; a change to one language re-uploads only that language.
- The faucet page calls the faucet API, which must allow `https://dashabc123.dash.site` and
  `https://dashabc.dash.site` (CORS and the Turnstile widget's hostnames); see
  `faucet/wrangler.jsonc`.
