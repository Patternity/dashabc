// Test doubles: an in-memory SQLite (sql.js) behind the same exec() shape as
// Durable Object storage, and a scriptable chain source.
import initSqlJs from 'sql.js'
import { ChainError, type AddressTx, type ChainSource, type TxOutputInfo, type TxStatus } from '../src/chain'
import { loadConfig, type Config, type Env } from '../src/config'
import { hex, keyFromWif, newWif, txidOf, type HotKey, type Utxo } from '../src/dash'
import { Faucet } from '../src/faucet'
import { Ledger, type Sql, type Transaction } from '../src/ledger'

const SQL = await initSqlJs()

export function memorySql (): { sql: Sql, transaction: Transaction } {
  const db = new SQL.Database()
  let depth = 0
  const sql: Sql = {
    exec (query, ...bindings) {
      const statement = db.prepare(query)
      statement.bind(bindings as Array<string | number | null>)
      const rows: Array<Record<string, unknown>> = []
      while (statement.step()) rows.push(statement.getAsObject())
      statement.free()
      return { toArray: () => rows }
    }
  }
  const transaction: Transaction = fn => {
    if (depth > 0) return fn()
    depth++
    db.exec('BEGIN')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    } finally {
      depth--
    }
  }
  return { sql, transaction }
}

export class FakeChain implements ChainSource {
  utxoSet: Utxo[] = []
  known = new Map<string, TxStatus>()
  broadcasts: string[] = []
  history: AddressTx[] = []
  outputsByTx = new Map<string, TxOutputInfo[]>()
  broadcastBehaviour: Array<'ok' | 'rejected' | 'ambiguous' | 'lost_reply'> = []
  unavailable = false
  /** Script of the hot wallet; accepted payouts turn its change into an unconfirmed UTXO */
  hotScript = ''

  async utxos (): Promise<Utxo[]> {
    if (this.unavailable) throw new ChainError('down', 'unavailable')
    return this.utxoSet.map(u => ({ ...u }))
  }

  async status (txid: string): Promise<TxStatus | null> {
    if (this.unavailable) throw new ChainError('down', 'unavailable')
    return this.known.get(txid) ?? null
  }

  async outputs (txid: string): Promise<TxOutputInfo[] | null> {
    return this.outputsByTx.get(txid) ?? null
  }

  async broadcast (rawHex: string): Promise<void> {
    this.broadcasts.push(rawHex)
    const behaviour = this.broadcastBehaviour.shift() ?? 'ok'
    if (behaviour === 'rejected') throw new ChainError('Missing inputs', 'rejected')
    if (behaviour === 'ambiguous') throw new ChainError('timeout', 'ambiguous')
    this.accept(rawHex)
    if (behaviour === 'lost_reply') throw new ChainError('timeout', 'ambiguous')
  }

  // Like a node's mempool: spent coins disappear, change appears unconfirmed
  private accept (rawHex: string): void {
    const tx = parseTx(rawHex)
    const id = txidOf(hex.decode(rawHex))
    if (this.known.has(id)) return
    this.known.set(id, { confirmations: 0, instantLocked: false })
    this.utxoSet = this.utxoSet.filter(u => !tx.inputs.some(i => i.txid === u.txid && i.vout === u.vout))
    tx.outputs.forEach((o, vout) => { if (o.script === this.hotScript) this.utxoSet.push({ txid: id, vout, amount: o.amount, confirmations: 0 }) })
  }

  async addressTransactions (): Promise<AddressTx[]> {
    if (this.unavailable) throw new ChainError('down', 'unavailable')
    return this.history
  }
}

/** Minimal parser of classic transactions for the fake mempool */
export function parseTx (rawHex: string): { inputs: Array<{ txid: string, vout: number }>, outputs: Array<{ amount: number, script: string }> } {
  const b = hex.decode(rawHex)
  const view = new DataView(b.buffer)
  let o = 4
  const varint = (): number => { const n = b[o++]; if (n < 0xfd) return n; const v = view.getUint16(o, true); o += 2; return v }
  const inputs = Array.from({ length: varint() }, () => {
    const id = hex.encode(b.slice(o, o + 32).reverse()); o += 32
    const vout = view.getUint32(o, true); o += 4
    const scriptLength = varint()
    o += scriptLength + 4
    return { txid: id, vout }
  })
  const outputs = Array.from({ length: varint() }, () => {
    const amount = Number(view.getBigUint64(o, true)); o += 8
    const len = varint(); const script = hex.encode(b.slice(o, o + len)); o += len
    return { amount, script }
  })
  return { inputs, outputs }
}

export const txid = (n: number): string => n.toString(16).padStart(64, '0')

export interface Harness {
  faucet: Faucet
  ledger: Ledger
  chain: FakeChain
  key: HotKey
  config: Config
  clock: { now: number }
  /** A new faucet on the same database, as after a restart of the Durable Object */
  restart: () => Faucet
}

export function harness (env: Partial<Env> = {}, options: { key?: HotKey | null } = {}): Harness {
  const config = loadConfig({ ...env } as Env)
  const { sql, transaction } = memorySql()
  const ledger = new Ledger(sql, transaction, config)
  const chain = new FakeChain()
  const key = options.key === undefined ? keyFromWif(newWif('testnet'), 'testnet') : options.key
  if (key != null) chain.hotScript = hex.encode(key.script)
  const clock = { now: Date.UTC(2027, 0, 10, 12, 0, 0) }
  let id = 0
  const start = (): Faucet => new Faucet({
    config,
    ledger: new Ledger(sql, transaction, config),
    chain,
    key,
    now: () => clock.now,
    newId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`,
    hashKey: async value => `h:${value}`
  })
  return { faucet: start(), ledger, chain, key: key as HotKey, config, clock, restart: start }
}

/** A fresh testnet address that is not the faucet's */
export const someAddress = (): string => keyFromWif(newWif('testnet'), 'testnet').address
export const someMainnetAddress = (): string => keyFromWif(newWif('mainnet'), 'mainnet').address
