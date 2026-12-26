// Durable state of the faucet in the Durable Object's SQLite database. The
// ledger exposes primitives (reserve, release, mark, record); the Faucet
// controller sequences them. Every amount is an integer number of duffs.

import type { Config } from './config'

export interface SqlCursor { toArray: () => Array<Record<string, unknown>> }
export interface Sql { exec: (query: string, ...bindings: unknown[]) => SqlCursor }
export type Transaction = <T>(fn: () => T) => T

export type ClaimStatus = 'reserved' | 'signed' | 'broadcast' | 'confirmed' | 'failed' | 'unknown'

export interface Claim {
  id: string
  idem: string
  address: string
  amount: number
  freePart: number
  communityPart: number
  matchedPart: number
  sponsoredPart: number
  day: string
  hour: string
  status: ClaimStatus
  txid: string | null
  raw: string | null
  fee: number | null
  attempts: number
  error: string | null
  createdAt: number
  updatedAt: number
}

export type LimitCode = 'hourly_limit' | 'daily_limit' | 'budget_exhausted' | 'rate_limited' | 'idempotency_conflict'

export class LimitError extends Error {
  constructor (readonly code: LimitCode, message: string) {
    super(message)
  }
}

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS claims (
    id TEXT PRIMARY KEY, idem TEXT NOT NULL UNIQUE, address TEXT NOT NULL, amount INTEGER NOT NULL,
    free_part INTEGER NOT NULL, community_part INTEGER NOT NULL, matched_part INTEGER NOT NULL, sponsored_part INTEGER NOT NULL,
    day TEXT NOT NULL, hour TEXT NOT NULL, status TEXT NOT NULL, txid TEXT, raw TEXT, fee INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS claims_address ON claims (address, created_at)',
  'CREATE INDEX IF NOT EXISTS claims_status ON claims (status)',
  'CREATE TABLE IF NOT EXISTS reserved_inputs (txid TEXT NOT NULL, vout INTEGER NOT NULL, claim_id TEXT NOT NULL, PRIMARY KEY (txid, vout))',
  'CREATE TABLE IF NOT EXISTS usage (period TEXT PRIMARY KEY, free_used INTEGER NOT NULL DEFAULT 0, total_used INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS rate_events (key TEXT NOT NULL, at INTEGER NOT NULL, claim_id TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS rate_events_key ON rate_events (key, at)',
  `CREATE TABLE IF NOT EXISTS contributions (
    txid TEXT NOT NULL, vout INTEGER NOT NULL, amount INTEGER NOT NULL, matched INTEGER NOT NULL,
    kind TEXT NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY (txid, vout))`,
  'CREATE TABLE IF NOT EXISTS external_credits (ref TEXT PRIMARY KEY, source TEXT NOT NULL, amount INTEGER NOT NULL, at INTEGER NOT NULL)'
]

const DAY_MS = 86_400_000
/** How long the coins of a settled payout stay reserved, so a lagging explorer cannot offer them again */
export const SPENT_SETTLED_MS = 30 * 60_000

export const dayKey = (now: number): string => new Date(now).toISOString().slice(0, 10)
export const hourKey = (now: number): string => new Date(now).toISOString().slice(0, 13)
export const nextReset = (now: number): number => (Math.floor(now / DAY_MS) + 1) * DAY_MS

const toClaim = (row: Record<string, unknown>): Claim => ({
  id: String(row.id),
  idem: String(row.idem),
  address: String(row.address),
  amount: Number(row.amount),
  freePart: Number(row.free_part),
  communityPart: Number(row.community_part),
  matchedPart: Number(row.matched_part),
  sponsoredPart: Number(row.sponsored_part),
  day: String(row.day),
  hour: String(row.hour),
  status: row.status as ClaimStatus,
  txid: row.txid == null ? null : String(row.txid),
  raw: row.raw == null ? null : String(row.raw),
  fee: row.fee == null ? null : Number(row.fee),
  attempts: Number(row.attempts),
  error: row.error == null ? null : String(row.error),
  createdAt: Number(row.created_at),
  updatedAt: Number(row.updated_at)
})

export class Ledger {
  constructor (private readonly sql: Sql, private readonly transaction: Transaction, private readonly config: Config) {
    for (const statement of SCHEMA) sql.exec(statement)
  }

  // --- meta ----------------------------------------------------------------

  get (key: string): string | null {
    const row = this.sql.exec('SELECT value FROM meta WHERE key = ?', key).toArray()[0]
    return row == null ? null : String(row.value)
  }

  set (key: string, value: string | number): void {
    this.sql.exec('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, String(value))
  }

  num (key: string): number {
    return Number(this.get(key) ?? 0)
  }

  private add (key: string, delta: number): void {
    this.set(key, this.num(key) + delta)
  }

  // --- claims --------------------------------------------------------------

  claim (id: string): Claim | null {
    const row = this.sql.exec('SELECT * FROM claims WHERE id = ?', id).toArray()[0]
    return row == null ? null : toClaim(row)
  }

  claimByIdem (idem: string): Claim | null {
    const row = this.sql.exec('SELECT * FROM claims WHERE idem = ?', idem).toArray()[0]
    return row == null ? null : toClaim(row)
  }

  /** Time of the last claim for this address that did not fail */
  lastClaimAt (address: string): number | null {
    const row = this.sql.exec("SELECT MAX(created_at) AS at FROM claims WHERE address = ? AND status != 'failed'", address).toArray()[0]
    return row?.at == null ? null : Number(row.at)
  }

  hasClaimed (addresses: string[]): boolean {
    if (addresses.length === 0) return false
    const marks = addresses.map(() => '?').join(',')
    return this.sql.exec(`SELECT 1 FROM claims WHERE address IN (${marks}) LIMIT 1`, ...addresses).toArray().length > 0
  }

  pending (limit: number): Claim[] {
    return this.sql.exec("SELECT * FROM claims WHERE status IN ('signed', 'broadcast') ORDER BY created_at LIMIT ?", limit).toArray().map(toClaim)
  }

  /** Claims that reserved a budget but never signed, for example after an eviction */
  stale (before: number): Claim[] {
    return this.sql.exec("SELECT * FROM claims WHERE status = 'reserved' AND updated_at < ?", before).toArray().map(toClaim)
  }

  rateCount (key: string, since: number): number {
    return Number(this.sql.exec('SELECT COUNT(*) AS n FROM rate_events WHERE key = ? AND at > ?', key, since).toArray()[0].n)
  }

  private usage (period: string): { free: number, total: number } {
    const row = this.sql.exec('SELECT free_used, total_used FROM usage WHERE period = ?', period).toArray()[0]
    return { free: Number(row?.free_used ?? 0), total: Number(row?.total_used ?? 0) }
  }

  private addUsage (period: string, free: number, total: number): void {
    this.sql.exec(`INSERT INTO usage (period, free_used, total_used) VALUES (?, ?, ?)
      ON CONFLICT (period) DO UPDATE SET free_used = free_used + excluded.free_used, total_used = total_used + excluded.total_used`,
    period, free, total)
  }

  /**
   * Atomically checks every limit and takes the payout from the budgets:
   * today's free budget first, then the community, matching and sponsored pools,
   * which survive the daily reset. Rate events are recorded in the same step.
   */
  reserve (input: { id: string, idem: string, address: string, now: number, rateKeys: Array<{ key: string, limit: number }> }): Claim {
    return this.transaction(() => {
      const { id, idem, address, now } = input
      const amount = this.config.payout
      const day = dayKey(now)
      const hour = hourKey(now)

      for (const { key, limit } of input.rateKeys) {
        if (this.rateCount(key, now - DAY_MS) >= limit) throw new LimitError('rate_limited', 'Too many claims from this network today')
      }

      const today = this.usage(`d:${day}`)
      const thisHour = this.usage(`h:${hour}`)
      if (thisHour.total + amount > this.config.hourlyLimit) throw new LimitError('hourly_limit', 'The hourly limit is reached')
      if (today.total + amount > this.config.absoluteDaily) throw new LimitError('daily_limit', 'The daily limit is reached')

      let rest = amount
      const take = (available: number): number => {
        const part = Math.min(Math.max(available, 0), rest)
        rest -= part
        return part
      }
      const freePart = take(this.config.freeDaily - today.free)
      const communityPart = take(this.num('pool_community'))
      const matchedPart = take(this.num('pool_matched'))
      const sponsoredPart = take(this.num('pool_sponsored'))
      if (rest > 0) throw new LimitError('budget_exhausted', 'The budget is used up until the next reset or contribution')

      this.sql.exec(`INSERT INTO claims (id, idem, address, amount, free_part, community_part, matched_part, sponsored_part,
        day, hour, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?)`,
      id, idem, address, amount, freePart, communityPart, matchedPart, sponsoredPart, day, hour, now, now)
      this.addUsage(`d:${day}`, freePart, amount)
      this.addUsage(`h:${hour}`, 0, amount)
      this.add('pool_community', -communityPart)
      this.add('pool_matched', -matchedPart)
      this.add('pool_sponsored', -sponsoredPart)
      for (const { key } of input.rateKeys) this.sql.exec('INSERT INTO rate_events (key, at, claim_id) VALUES (?, ?, ?)', key, now, id)

      return this.claim(id)!
    })
  }

  /** Returns the budget of a payout that did not happen and frees its coins */
  release (id: string, error: string, now: number): void {
    this.transaction(() => {
      const claim = this.claim(id)
      if (claim == null || claim.status === 'failed' || claim.status === 'confirmed' || claim.status === 'unknown') return

      this.addUsage(`d:${claim.day}`, -claim.freePart, -claim.amount)
      this.addUsage(`h:${claim.hour}`, 0, -claim.amount)
      this.add('pool_community', claim.communityPart)
      this.add('pool_matched', claim.matchedPart)
      this.add('pool_sponsored', claim.sponsoredPart)
      this.sql.exec('DELETE FROM reserved_inputs WHERE claim_id = ?', id)
      // A payout that failed on the faucet's side does not count against the visitor's limits
      this.sql.exec('DELETE FROM rate_events WHERE claim_id = ?', id)
      this.sql.exec("UPDATE claims SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", error, now, id)
    })
  }

  /** Stores the signed bytes before the broadcast, so a retry sends the same transaction */
  markSigned (id: string, tx: { txid: string, hex: string, fee: number, inputs: Array<{ txid: string, vout: number }> }, now: number): void {
    this.transaction(() => {
      for (const input of tx.inputs) {
        this.sql.exec('INSERT INTO reserved_inputs (txid, vout, claim_id) VALUES (?, ?, ?)', input.txid, input.vout, id)
      }
      this.sql.exec("UPDATE claims SET status = 'signed', txid = ?, raw = ?, fee = ?, updated_at = ? WHERE id = ? AND status = 'reserved'",
        tx.txid, tx.hex, tx.fee, now, id)
    })
  }

  markAttempt (id: string, now: number, error: string | null): void {
    this.sql.exec('UPDATE claims SET attempts = attempts + 1, error = ?, updated_at = ? WHERE id = ?', error, now, id)
  }

  markBroadcast (id: string, now: number): void {
    this.sql.exec("UPDATE claims SET status = 'broadcast', error = NULL, updated_at = ? WHERE id = ? AND status = 'signed'", now, id)
  }

  /**
   * Ends a claim whose payout the explorer never showed. It may still have been
   * paid, so the budget stays spent and the address keeps its cooldown. prune()
   * frees the coins later. If they are spent, the network refuses the next
   * payout that uses them.
   */
  markUnknown (id: string, now: number): void {
    this.sql.exec("UPDATE claims SET status = 'unknown', updated_at = ? WHERE id = ? AND status IN ('signed', 'broadcast')", now, id)
  }

  markConfirmed (id: string, now: number): void {
    this.transaction(() => {
      const claim = this.claim(id)
      if (claim == null || (claim.status !== 'signed' && claim.status !== 'broadcast')) return
      // The spent coins stay reserved until prune(): an explorer that lags may still list them as unspent
      this.sql.exec("UPDATE claims SET status = 'confirmed', updated_at = ? WHERE id = ?", now, id)
      this.add('total_distributed', claim.amount)
      this.add('claims_success', 1)
    })
  }

  reservedOutpoints (): Set<string> {
    return new Set(this.sql.exec('SELECT txid, vout FROM reserved_inputs').toArray().map(row => `${String(row.txid)}:${Number(row.vout)}`))
  }

  /** Transactions created by the faucet; their unconfirmed change may be spent */
  ownTxids (): Set<string> {
    return new Set(this.sql.exec("SELECT txid FROM claims WHERE txid IS NOT NULL AND status != 'failed'").toArray().map(row => String(row.txid)))
  }

  // --- contributions -------------------------------------------------------

  hasContribution (txid: string, vout: number): boolean {
    return this.sql.exec('SELECT 1 FROM contributions WHERE txid = ? AND vout = ?', txid, vout).toArray().length > 0
  }

  /**
   * Counts a confirmed testnet contribution exactly once per outpoint. Matching
   * comes from a separate, limited Patternity budget. Coins sent straight back
   * from an address with an earlier claim are not matched. Coins that took a
   * detour still are, up to that budget.
   */
  recordContribution (input: { txid: string, vout: number, amount: number, fromAddresses: string[], now: number }): { recorded: boolean, matched: number } {
    return this.transaction(() => {
      if (this.hasContribution(input.txid, input.vout)) return { recorded: false, matched: 0 }

      const recycled = this.hasClaimed(input.fromAddresses)
      let matched = 0
      if (!recycled && input.amount >= this.config.minMatchedContribution) {
        // The cap is per transaction, however many outputs it has
        const given = Number(this.sql.exec('SELECT COALESCE(SUM(matched), 0) AS m FROM contributions WHERE txid = ?', input.txid).toArray()[0]?.m ?? 0)
        const wanted = Math.min(input.amount * (this.config.matchingMultiplier - 1), Math.max(0, this.config.matchingCapPerTx - given))
        matched = Math.max(0, Math.min(wanted, this.config.matchingBudget - this.num('matching_used')))
      }

      this.sql.exec('INSERT INTO contributions (txid, vout, amount, matched, kind, seen_at) VALUES (?, ?, ?, ?, ?, ?)',
        input.txid, input.vout, input.amount, matched, recycled ? 'returned' : 'community', input.now)
      this.add('pool_community', input.amount)
      this.add('pool_matched', matched)
      this.add('matching_used', matched)
      this.add('contributions_total', input.amount)
      this.add('matched_total', matched)

      return { recorded: true, matched }
    })
  }

  /**
   * Reserved for a future authorised payment service (Patternity Dash Payments).
   * Idempotent by reference. Not reachable over HTTP in this version.
   */
  creditExternal (ref: string, source: string, amount: number, now: number): boolean {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Credit must be a positive integer number of duffs')
    return this.transaction(() => {
      if (this.sql.exec('SELECT 1 FROM external_credits WHERE ref = ?', ref).toArray().length > 0) return false
      this.sql.exec('INSERT INTO external_credits (ref, source, amount, at) VALUES (?, ?, ?, ?)', ref, source, amount, now)
      this.add('pool_sponsored', amount)
      this.add('sponsored_total', amount)
      return true
    })
  }

  // --- housekeeping and statistics ----------------------------------------

  prune (now: number): void {
    this.sql.exec(`DELETE FROM reserved_inputs WHERE claim_id IN
      (SELECT id FROM claims WHERE status IN ('confirmed', 'unknown') AND updated_at < ?)`, now - SPENT_SETTLED_MS)
    this.sql.exec('DELETE FROM rate_events WHERE at < ?', now - 2 * DAY_MS)
    this.sql.exec('DELETE FROM usage WHERE period < ?', `d:${dayKey(now - 7 * DAY_MS)}`)
    this.sql.exec("DELETE FROM usage WHERE period LIKE 'h:%' AND period < ?", `h:${hourKey(now - DAY_MS)}`)
    // Raw transactions are only needed until the payout settles
    this.sql.exec("UPDATE claims SET raw = NULL WHERE status IN ('confirmed', 'failed', 'unknown') AND updated_at < ?", now - DAY_MS)
  }

  /** Coins that left the hot wallet (payouts and fees) since `since` */
  outflowSince (since: number): number {
    const row = this.sql.exec("SELECT SUM(amount + COALESCE(fee, 0)) AS total FROM claims WHERE status = 'confirmed' AND created_at >= ?", since).toArray()[0]
    return Number(row?.total ?? 0)
  }

  firstClaimAt (): number | null {
    const row = this.sql.exec("SELECT MIN(created_at) AS at FROM claims WHERE status = 'confirmed'").toArray()[0]
    return row?.at == null ? null : Number(row.at)
  }

  todayUsage (now: number): { free: number, total: number, hour: number } {
    const today = this.usage(`d:${dayKey(now)}`)
    return { free: today.free, total: today.total, hour: this.usage(`h:${hourKey(now)}`).total }
  }
}
