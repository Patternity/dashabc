// Public testnet data sources. Insight (dash.org) lists UTXOs, reports
// transactions and relays raw transactions; Dashscan (pshenmic) lists the
// transactions of an address together with their input addresses and ChainLock
// state, which the contribution detector needs. Response mapping for Dashscan
// follows DashscanCoreSource in Patternity Treasury (MIT).

import type { Utxo } from './dash'

const TXID = /^[0-9a-f]{64}$/
const TIMEOUT_MS = 8_000
/** Withdrawals from Dash Platform and block rewards never have a sender address */
const SENDERLESS = new Set(['ASSET_UNLOCK', 'COINBASE'])

export type ChainErrorKind = 'unavailable' | 'rejected' | 'ambiguous'

export class ChainError extends Error {
  constructor (message: string, readonly kind: ChainErrorKind) {
    super(message)
  }
}

export interface TxStatus {
  confirmations: number
  instantLocked: boolean
}

export interface TxOutputInfo {
  index: number
  address: string | null
  amount: number
}

export interface AddressTx {
  txid: string
  confirmations: number
  chainLocked: boolean
  inputAddresses: string[]
  /** False while the explorer has not listed the sender of every input */
  sendersListed: boolean
  outputs: TxOutputInfo[]
}

/** The faucet depends on this interface only; tests replace it with a fake */
export interface ChainSource {
  utxos: (address: string) => Promise<Utxo[]>
  /** null when the network does not know the transaction */
  status: (txid: string) => Promise<TxStatus | null>
  /** Outputs of a transaction as Insight reports them, to cross-check another source */
  outputs: (txid: string) => Promise<TxOutputInfo[] | null>
  broadcast: (rawHex: string) => Promise<void>
  /** Newest transactions of an address, with input addresses */
  addressTransactions: (address: string) => Promise<AddressTx[]>
}

const duffs = (value: unknown): number => {
  const text = String(value)
  if (!/^\d+$/.test(text)) throw new ChainError('Data source returned an invalid amount', 'unavailable')
  const n = Number(text)
  if (!Number.isSafeInteger(n)) throw new ChainError('Data source returned an amount out of range', 'unavailable')
  return n
}

// Insight reports DASH as a decimal; convert without floating point drift
const dashString = (value: unknown): number => {
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(String(value))
  if (match == null) throw new ChainError('Data source returned an invalid amount', 'unavailable')
  return Number(match[1]) * 100_000_000 + Number((match[2] ?? '').padEnd(8, '0'))
}

// Node relay errors that mean the transaction is already known to the network
const ALREADY_KNOWN = /already (?:in (?:the )?block ?chain|known|have transaction)|txn-already-(?:known|in-mempool)|transaction already in/i
// Errors that definitely reject these bytes
const REJECTED = /missing ?inputs|inputs-?spent|bad-txns|mempool-conflict|non-mandatory|mandatory-script|insufficient fee|min relay fee|dust|txn-mempool-conflict|TX decode failed/i

export class PublicChainSource implements ChainSource {
  // The arrow keeps `fetch` bound to the global scope; Workers reject it called as a method
  constructor (private readonly insightUrl: string, private readonly dashscanUrl: string,
    private readonly fetcher: typeof fetch = async (input, init) => await fetch(input, init)) {}

  async utxos (address: string): Promise<Utxo[]> {
    const list = await this.json<Array<{ address: string, txid: string, vout: number, satoshis: number, confirmations?: number }>>(
      `${this.insightUrl}/addr/${address}/utxo`)

    if (!Array.isArray(list)) throw new ChainError('Insight returned no UTXO list', 'unavailable')

    return list.map(utxo => {
      if (utxo.address !== address || !TXID.test(utxo.txid) || !Number.isInteger(utxo.vout)) {
        throw new ChainError('Insight returned an unexpected output', 'unavailable')
      }
      return { txid: utxo.txid, vout: utxo.vout, amount: duffs(utxo.satoshis), confirmations: Number(utxo.confirmations ?? 0) }
    })
  }

  async status (txid: string): Promise<TxStatus | null> {
    const tx = await this.json<{ txid: string, confirmations?: number, txlock?: boolean } | null>(`${this.insightUrl}/tx/${txid}`, true)
    if (tx == null) return null
    if (tx.txid !== txid) throw new ChainError('Insight returned another transaction', 'unavailable')
    return { confirmations: Number(tx.confirmations ?? 0), instantLocked: tx.txlock === true }
  }

  async outputs (txid: string): Promise<TxOutputInfo[] | null> {
    const tx = await this.json<{ txid: string, vout: Array<{ n: number, value: string, scriptPubKey?: { addresses?: string[] } }> } | null>(
      `${this.insightUrl}/tx/${txid}`, true)
    if (tx == null) return null
    if (tx.txid !== txid) throw new ChainError('Insight returned another transaction', 'unavailable')
    return tx.vout.map(output => ({ index: output.n, address: output.scriptPubKey?.addresses?.[0] ?? null, amount: dashString(output.value) }))
  }

  async broadcast (rawHex: string): Promise<void> {
    let response: Response
    try {
      response = await this.fetcher(`${this.insightUrl}/tx/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rawtx: rawHex }),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
    } catch (error) {
      // The request may or may not have reached the node
      throw new ChainError(`Broadcast outcome unknown: ${(error as Error).message}`, 'ambiguous')
    }

    if (response.ok) return

    const text = (await response.text().catch(() => '')).slice(0, 300)
    if (ALREADY_KNOWN.test(text)) return
    if (response.status === 400 && REJECTED.test(text)) throw new ChainError(`Broadcast rejected: ${text}`, 'rejected')
    throw new ChainError(`Broadcast outcome unknown (status ${response.status}): ${text}`, 'ambiguous')
  }

  async addressTransactions (address: string): Promise<AddressTx[]> {
    const page = await this.json<{ resultSet: Array<{
      hash: string
      type?: string
      confirmations?: number | null
      blockHeight: number | null
      chainLocked: boolean
      vIn: Array<{ address: string | null }> | null
      vOut: Array<{ address: string | null, addresses?: string[] | null, value: number | string | null, number: number | null }> | null
    }> }>(`${this.dashscanUrl}/address/${address}/transactions?limit=100&page=1&order=desc`)

    if (!Array.isArray(page?.resultSet)) throw new ChainError('Dashscan returned no transaction list', 'unavailable')

    return page.resultSet.map(tx => {
      if (!TXID.test(tx.hash)) throw new ChainError('Dashscan returned an invalid transaction', 'unavailable')
      const senders = (tx.vIn ?? []).map(input => input.address).filter((a): a is string => a != null && a !== '')
      return {
        txid: tx.hash,
        confirmations: Number(tx.confirmations ?? (tx.blockHeight != null ? 1 : 0)),
        chainLocked: tx.chainLocked === true,
        inputAddresses: senders,
        sendersListed: SENDERLESS.has(tx.type ?? '') || (senders.length > 0 && senders.length === tx.vIn?.length),
        outputs: (tx.vOut ?? []).map((output, index) => ({
          index: output.number ?? index,
          address: output.address ?? output.addresses?.[0] ?? null,
          amount: duffs(output.value)
        }))
      }
    })
  }

  private async json<T> (url: string, nullOn404 = false): Promise<T> {
    let response: Response
    try {
      // Workers support only 'follow' and 'manual'; a redirect is treated as an error below
      response = await this.fetcher(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'manual' })
    } catch (error) {
      throw new ChainError(`Data source is not available: ${(error as Error).message}`, 'unavailable')
    }

    if (response.status >= 300 && response.status < 400) throw new ChainError('Data source answered with a redirect', 'unavailable')

    if (nullOn404 && response.status === 404) return null as T
    if (!response.ok) throw new ChainError(`Data source answered with status ${response.status}`, 'unavailable')

    try {
      return await response.json() as T
    } catch {
      throw new ChainError('Data source returned invalid JSON', 'unavailable')
    }
  }
}
