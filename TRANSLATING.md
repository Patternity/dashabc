# Translating the guide

The guide is built from language-neutral layout and styles plus one set of
text files per language. English (`en`) is the default and reference
language. Adding a language does not require changes to the layout, styles or
scripts.

## Files per language

| File | Contents |
|------|----------|
| `src/i18n/<code>.json` | Interface strings: page metadata, buttons, cover, labels, print headers, footer |
| `src/content/<code>.html` | The text of the guide: all parts, figures, tables and the glossary |

Shared files, edited only for changes that apply to every language:

| File | Contents |
|------|----------|
| `src/languages.json` | List of languages, their URL paths and draft status, site and repository URLs, credits |
| `src/translations.json` | For each translation, the fingerprints of the English sections it was last brought up to date with (written by `npm run translations:mark`) |
| `src/layout.html` | Page template: head, top bar, cover, sidebar, footer |
| `assets/css/style.css` | Screen and print styles |
| `assets/js/main.js` | Sidebar contents, scroll tracking, menus |
| `scripts/build.mjs` | Build script |

## Adding a language

1. Add an entry to `src/languages.json`, for example
   `{ "code": "es", "path": "es/", "draft": true }`. The code is a BCP 47
   language tag; the path is where the page is published. Keep `"draft": true`
   until a native speaker has reviewed the translation (see below).
2. Copy `src/i18n/en.json` to `src/i18n/<code>.json` and translate every
   value. Keep the keys unchanged.
3. Copy `src/content/en.html` to `src/content/<code>.html` and translate the
   text. Keep the markup, classes and `id` attributes unchanged.
4. Run `npm run translations:mark <code>` to record that the translation
   matches the current English text.
5. Run `npm ci` once, then `npm run build`. It writes `dist/<path>/index.html`,
   `dist/downloads/dashabc-<code>.pdf` and `dist/assets/og/<code>.png`,
   and adds the language to the switcher on every page. Check the result with
   `python3 -m http.server 8000 --directory dist`.
6. Commit the sources only and open a pull request to `master`. The workflow
   builds the site and attaches it to the run; merging the pull request
   publishes the new language.

## Rules for content files

- The build compares every content file with `src/content/en.html` and fails
  if the `id` attributes or the number of `h3` headings per section differ.
  Anchors such as `#part-6` and the reader's position when switching
  language depend on this.
- Translate the `data-toc` attributes: they are the labels in the sidebar.
- Keep `<span data-age-since="YYYY-MM-DD">…</span>` around the age of the
  project and translate only the text inside it. The build replaces that text
  with the current age from `project_age` in the interface strings, and the
  page updates it again when it is opened, so the sentence never goes stale.
- Text inside `<dfn>` marks a term at its first appearance. Keep the
  explanation next to it in the same sentence.
- Keep numbers, versions and dates identical to the English text. Format them
  according to the conventions of the target language (decimal separator,
  thousands separator, date order).
- Adapt analogies to the readers of the language where the English one does
  not work (for example, the currency used to explain duffs and credits).
- Keep the glossary headwords in English and in English alphabetical order,
  put the term in the target language in a `<span>` after the headword, and
  translate the definition. Readers meet the English terms in wallets and
  documentation. Keep the `id="g-address"` entry.
- Use the terminology table below, so that every page and every language
  name the same thing the same way.

## Rules for interface strings

- Values are inserted as plain text and are escaped automatically.
- Keys ending in `_html` hold markup and are inserted as is. Use them only for
  links and emphasis.
- `labels.faq` is the prefix of every "Frequently asked" box.
- `project_age` words an age: `almost` is used in the last three months
  before an anniversary, `exact` otherwise. `{n}` is the number and `{unit}`
  the word for years, chosen from `unit` by the plural rules of the language
  (`one`, `few`, `many`, `other`; `other` is required).
- `print.*` are the running headers and footers of the PDF. `print.page` is
  placed before the page number.
- `font_preload` names the font file preloaded for the language
  (`golos-text-latin.woff2`, `golos-text-cyrillic.woff2` or
  `golos-text-latin-ext.woff2`). Leave it out for a script the bundled fonts
  do not cover.
- `font_stack` (optional) replaces the font stack for the language, for
  example `"Noto Sans Thai", system-ui, sans-serif`, when the bundled fonts
  lack its script.
- `dir` is `ltr` or `rtl`.
- `footer.license_html` states the license of the guide. Keep both links:
  the CC BY 4.0 link (point it to the license deed in the target language if
  Creative Commons has one) and the MIT link to the repository's `LICENSE`.
- `credits.*` are the role labels shown next to the contributors' names. The
  names and profile links are shared and live in `src/languages.json`; every
  `role` listed there needs a label in each language.
- `translation.draft_html` (required while the language is a draft) is the
  notice on the cover and at the start of the PDF. `translation.outdated_html`
  (required for every translation) is shown at the top of a section whose
  English original changed after the translation. In both, `{issues_url}`,
  `{reference_url}` and `{section_url}` are replaced with the repository's
  issues page, the English page and the English version of the section.

## Draft and reviewed translations

A language with `"draft": true` in `src/languages.json` is a machine-assisted
draft that no native speaker has reviewed yet. Its pages say so on the cover
and at the start of the PDF, with a link to the repository's issues.

To review a draft, read it against the English page, fix the text in
`src/content/<code>.html` and `src/i18n/<code>.json`, and open a pull request.
When the whole text has been reviewed, remove `"draft": true` from the entry;
`translation.draft_html` is then no longer used and can be deleted.

## Keeping translations up to date

The build fingerprints every `<section>` of the English text. When an English
section changes, every translation of it is marked as possibly outdated: the
build prints a warning and the page shows `translation.outdated_html` at the
top of that section until the translation is updated.

```sh
npm run translations              # each language and its outdated sections
npm run translations:mark uk      # after updating uk: record it as up to date
```

Update the Russian text together with the English one, as before, and run
`npm run translations:mark ru` in the same pull request.

## Terminology

Names of Dash products, protocols and transaction types stay in English in
every language: Dash, DASH, Dash Core, Dash Platform, InstantSend, ChainLock(s),
CoinJoin, DashPay, Dash Evo Tool, DPNS, LLMQ, DKG, BLS, Tenderdash, Drive, DAPI,
DPP, X11, ASIC, UTXO, TXID, KYC, PoSe, ProRegTx, ProUpServTx, proTxHash,
Orchard, Dashmate, DMT, Mainnet, Testnet, Devnet. `Identity` stays in English
as the name of the Platform account; `masternode` and `evonode` stay in
English unless the language has an established loanword (мастернода).

| English | es | pt-BR | de | fr | it | uk | ru |
|---|---|---|---|---|---|---|---|
| wallet | billetera | carteira | Wallet | portefeuille | wallet | гаманець | кошелёк |
| seed phrase | frase semilla | frase-semente | Seed-Phrase | phrase de récupération | frase di recupero | сід-фраза | сид-фраза |
| private / public key | clave privada / pública | chave privada / pública | privater / öffentlicher Schlüssel | clé privée / publique | chiave privata / pubblica | приватний / публічний ключ | приватный / публичный ключ |
| address | dirección | endereço | Adresse | adresse | indirizzo | адреса | адрес |
| node / full node | nodo / nodo completo | nó / nó completo | Node / Full Node | nœud / nœud complet | nodo / nodo completo | нода / повна нода | нода / полная нода |
| collateral | colateral | colateral | Collateral | collatéral | collaterale | застава | залог |
| fee | comisión | taxa | Gebühr | frais | commissione | комісія | комиссия |
| block reward | recompensa del bloque | recompensa do bloco | Blockbelohnung | récompense de bloc | ricompensa del blocco | винагорода за блок | награда за блок |
| treasury | tesorería | tesouraria | Treasury | trésorerie | tesoreria | скарбниця | казна |
| proposal | propuesta | proposta | Proposal | proposition | proposta | пропозиція | пропозал |
| superblock | superbloque | superbloco | Superblock | superbloc | superblocco | суперблок | суперблок |
| quorum | quórum | quórum | Quorum | quorum | quorum | кворум | кворум |
| credits | créditos | créditos | Credits | crédits | crediti | кредити | кредиты |
| data contract | contrato de datos | contrato de dados | Datenvertrag | contrat de données | contratto dati | контракт даних | контракт данных |
| shielded pool | pool blindado | pool blindado | Shielded Pool | pool protégé | pool schermato | захищений пул | shielded pool |
| state transition | transición de estado | transição de estado | Zustandsübergang | transition d’état | transizione di stato | перехід стану | переход состояния |
| validator | validador | validador | Validator | validateur | validatore | валідатор | валидатор |
| epoch | época | época | Epoche | époque | epoca | епоха | эпоха |
| mining / miner | minería / minero | mineração / minerador | Mining / Miner | minage / mineur | mining / miner | майнінг / майнер | майнинг / майнер |
| block explorer | explorador de bloques | explorador de blocos | Block-Explorer | explorateur de blocs | block explorer | оглядач блоків | обозреватель блоков |
| passphrase | passphrase | passphrase | Passphrase | passphrase | passphrase | парольна фраза | passphrase |

## Scripts, fonts and right-to-left languages

The bundled fonts cover Latin, Latin Extended and Cyrillic. Other scripts
(Greek, Arabic, Persian, Thai, CJK and others) fall back to system fonts: set
`font_stack` and leave out `font_preload` for such a language, or add font
files to `assets/fonts/` and `@font-face` rules to the stylesheet if a
consistent look is needed. Check the PDF too: Chrome on the build runner
needs the fonts installed to render the script.

For a right-to-left language set `"dir": "rtl"`. The stylesheet uses logical
properties (`inline-start` and `inline-end`), so the layout mirrors on its
own, and the mobile contents drawer slides in from the right. Review the
pages and the PDF with real text before publishing: arrows in figures and
mixed left-to-right strings (addresses, keys) may need attention.
