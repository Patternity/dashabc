// Mock tests of the faucet logic: fake chain, real SQLite (sql.js). No network.
import { describe, expect, it } from 'vitest'
import { ChainError } from '../src/chain'
import { FaucetError } from '../src/faucet'
import { harness, someAddress, someMainnetAddress, txid, type Harness } from './helpers'

const DASH = 100_000_000
let ipCounter = 0
const freshIp = (): string => `10.${++ipCounter % 250}.${Math.floor(ipCounter / 250)}.7`

function fund (h: Harness, ...amounts: number[]): void {
  h.chain.utxoSet = amounts.map((amount, i) => ({ txid: txid(1000 + i), vout: 0, amount, confirmations: 6 }))
}

const claim = async (h: Harness, address = someAddress(), idem = crypto.randomUUID(), ip = freshIp()) =>
  await h.faucet.claim({ address, idem, ip })

const code = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
    return 'ok'
  } catch (error) {
    if (error instanceof FaucetError) return error.code
    throw error
  }
}

describe('claims', () => {
  it('pays a testnet address and settles after confirmation', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    const view = await claim(h)

    expect(view.status).toBe('sent')
    expect(view.txid).toMatch(/^[0-9a-f]{64}$/)
    expect(view.explorerUrl).toContain(view.txid)
    expect(h.chain.broadcasts).toHaveLength(1)

    h.chain.known.set(view.txid!, { confirmations: 1, instantLocked: true })
    await h.faucet.poll()
    expect(h.faucet.claimStatus(view.id).status).toBe('confirmed')
    expect(h.faucet.status()).toMatchObject({ totalDistributed: 0.5 * DASH, successfulClaims: 1 })
  })

  it('rejects mainnet, invalid and own addresses', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    expect(await code(claim(h, someMainnetAddress()))).toBe('mainnet_address')
    expect(await code(claim(h, 'yNotAnAddress'))).toBe('invalid_address')
    expect(await code(claim(h, h.key.address))).toBe('own_address')
    expect(h.chain.broadcasts).toHaveLength(0)
  })

  it('answers a repeated request with the same claim and pays once', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    const address = someAddress()
    const [a, b] = await Promise.all([claim(h, address, 'same-key-000000001'), claim(h, address, 'same-key-000000001')])
    expect(a.id).toBe(b.id)
    expect(h.chain.broadcasts).toHaveLength(1)
    expect(await code(claim(h, someAddress(), 'same-key-000000001'))).toBe('idempotency_conflict')
  })

  it('serializes parallel claims so no coin is spent twice', async () => {
    const h = harness()
    fund(h, 1 * DASH, 1 * DASH, 1 * DASH, 1 * DASH)
    const views = await Promise.all([claim(h), claim(h), claim(h), claim(h)])
    expect(views.every(v => v.status === 'sent')).toBe(true)
    const inputs = h.chain.broadcasts.map(raw => raw.slice(10, 10 + 64))
    expect(new Set(inputs).size).toBe(4)
  })

  it('enforces the address cooldown', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    const address = someAddress()
    await claim(h, address)
    const error = await claim(h, address).catch(e => e as FaucetError)
    expect((error as FaucetError).code).toBe('address_cooldown')
    h.clock.now += 24 * 3_600_000 + 1
    expect((await claim(h, address)).status).toBe('sent')
  })

  it('limits claims per IP and per subnet', async () => {
    const h = harness({ IP_DAILY_CLAIMS: '2', SUBNET_DAILY_CLAIMS: '3' })
    fund(h, 10 * DASH)
    await claim(h, someAddress(), undefined, '192.0.2.1')
    await claim(h, someAddress(), undefined, '192.0.2.1')
    expect(await code(claim(h, someAddress(), undefined, '192.0.2.1'))).toBe('rate_limited')
    await claim(h, someAddress(), undefined, '192.0.2.2')
    h.clock.now += 3_600_000
    expect(await code(claim(h, someAddress(), undefined, '192.0.2.3'))).toBe('rate_limited')
  })

  it('stops at the hourly limit and when the free budget is used up', async () => {
    const h = harness({ FREE_DAILY_DASH: '1', HOURLY_LIMIT_DASH: '1' })
    fund(h, 10 * DASH)
    await claim(h)
    await claim(h)
    expect(await code(claim(h))).toBe('hourly_limit')
    // Today's budget is used up as well, and that is the longer wait
    expect(h.faucet.status().availability).toBe('budget_exhausted')
    h.clock.now += 3_600_000
    expect(await code(claim(h))).toBe('budget_exhausted')
    expect(h.faucet.status().availability).toBe('budget_exhausted')
  })

  it('reports the hourly limit apart from a used up day', async () => {
    const h = harness({ HOURLY_LIMIT_DASH: '1' })
    fund(h, 10 * DASH)
    await claim(h)
    await claim(h)
    expect(h.faucet.status().availability).toBe('hourly_limit')
    h.clock.now += 3_600_000
    expect(h.faucet.status().availability).toBe('available')
  })

  it('pauses on an empty wallet and returns the reserved budget', async () => {
    const h = harness()
    fund(h, 0.3 * DASH)
    expect(await code(claim(h, someAddress(), undefined, '192.0.2.50'))).toBe('insufficient_balance')
    expect(await code(claim(h, someAddress(), undefined, '192.0.2.50'))).toBe('insufficient_balance')
    expect(await code(claim(h, someAddress(), undefined, '192.0.2.50'))).toBe('insufficient_balance')
    expect(h.ledger.todayUsage(h.clock.now).total).toBe(0)
    expect(h.faucet.status().availability).toBe('low_balance')
  })

  it('does not spend unconfirmed coins of others', async () => {
    const h = harness()
    h.chain.utxoSet = [{ txid: txid(1), vout: 0, amount: 5 * DASH, confirmations: 0 }]
    expect(await code(claim(h))).toBe('insufficient_balance')
  })
})

describe('settling and runway', () => {
  it('keeps the coins of a confirmed payout reserved for a while, then releases them', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    const view = await claim(h)
    h.chain.known.set(view.txid!, { confirmations: 1, instantLocked: true })
    await h.faucet.poll()
    expect(h.faucet.claimStatus(view.id).status).toBe('confirmed')
    // A lagging explorer may still list the spent coin; it must not be offered again
    expect(h.ledger.reservedOutpoints().has(`${txid(1000)}:0`)).toBe(true)
    h.clock.now += 31 * 60_000
    await h.faucet.poll()
    expect(h.ledger.reservedOutpoints().size).toBe(0)
  })

  it('forecasts how long the hot wallet lasts and warns before it runs dry', async () => {
    const h = harness({ RUNWAY_WARN_DAYS: '3' })
    fund(h, 3 * DASH)
    for (let i = 0; i < 4; i++) {
      const view = await claim(h)
      h.chain.known.set(view.txid!, { confirmations: 1, instantLocked: true })
      await h.faucet.poll()
    }
    const status = h.faucet.status() as { avgDailySpend: number, runwayDays: number, refillWarning: string | null, operationalBalance: number }
    expect(status.avgDailySpend).toBeGreaterThanOrEqual(2 * DASH)
    expect(status.runwayDays).toBeLessThan(1)
    expect(status.refillWarning).toBe('low_runway')
  })
})

describe('broadcast outcomes', () => {
  it('releases coins and budget when the network rejects the payout', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    h.chain.broadcastBehaviour = ['rejected']
    expect(await code(claim(h))).toBe('broadcast_rejected')
    expect(h.ledger.reservedOutpoints().size).toBe(0)
    expect(h.ledger.todayUsage(h.clock.now).total).toBe(0)
    expect((await claim(h)).status).toBe('sent')
  })

  it('treats an ambiguous broadcast of a known transaction as sent', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    h.chain.broadcastBehaviour = ['ambiguous']
    const original = h.chain.status.bind(h.chain)
    h.chain.status = async id => (h.chain.broadcasts.length > 0 ? { confirmations: 0, instantLocked: false } : await original(id))
    const view = await claim(h)
    expect(view.status).toBe('sent')
    expect(h.chain.broadcasts).toHaveLength(1)
  })

  it('keeps an unclear payout pending and resends the same bytes, never a new payout', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    h.chain.broadcastBehaviour = ['ambiguous', 'ambiguous']
    const view = await claim(h)
    expect(view.status).toBe('pending')
    expect(h.chain.broadcasts).toHaveLength(2)
    expect(h.chain.broadcasts[0]).toBe(h.chain.broadcasts[1])

    await h.faucet.poll()
    expect(h.chain.broadcasts).toHaveLength(3)
    expect(h.chain.broadcasts[2]).toBe(h.chain.broadcasts[0])
    expect(h.faucet.claimStatus(view.id).status).toBe('sent')
    // The coins stay reserved for this payout
    expect(h.ledger.reservedOutpoints().size).toBe(1)
  })

  it('keeps a sent payout pending when a later broadcast is refused', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    const address = someAddress()
    const view = await claim(h, address)
    // Mined already, but the explorer lags: it answers 404, and the node reports the coins as spent
    h.chain.known.delete(view.txid!)
    h.chain.broadcastBehaviour = ['rejected']
    h.clock.now += 5 * 60_000
    await h.faucet.poll()
    expect(h.faucet.claimStatus(view.id).status).toBe('sent')
    expect(h.ledger.reservedOutpoints().size).toBe(1)
    expect(h.ledger.todayUsage(h.clock.now).total).toBe(h.config.payout)
    expect(await code(claim(h, address))).toBe('address_cooldown')
  })

  it('keeps the payout pending when only its second broadcast is refused', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    const address = someAddress()
    // The first broadcast arrives but its reply is lost, so the second one finds the coins spent
    const status = h.chain.status.bind(h.chain)
    h.chain.status = async () => null
    h.chain.broadcastBehaviour = ['lost_reply', 'rejected']
    const view = await claim(h, address)
    h.chain.status = status
    expect(view.status).toBe('pending')
    expect(h.ledger.reservedOutpoints().size).toBe(1)
    expect(await code(claim(h, address))).toBe('address_cooldown')
  })

  it('does not take a refusal after a restart for the first one', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    const address = someAddress()
    const broadcast = h.chain.broadcast.bind(h.chain)
    // The network accepts the payout, but the Worker stops before it can note that
    h.chain.broadcast = async raw => { await broadcast(raw); throw new Error('evicted') }
    await expect(claim(h, address)).rejects.toThrow('evicted')
    h.chain.broadcast = broadcast
    h.chain.known.clear()
    h.chain.broadcastBehaviour = ['rejected']
    await h.restart().poll()
    expect(h.ledger.pending(10)).toHaveLength(1)
    expect(await code(claim(h, address))).toBe('address_cooldown')
  })

  it('never pays an address twice when the explorer lost the payout and still lists its coins', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    const address = someAddress()
    const stale = h.chain.utxoSet
    h.chain.broadcastBehaviour = ['lost_reply', 'ambiguous']
    const status = h.chain.status.bind(h.chain)
    h.chain.status = async () => null
    const view = await claim(h, address)
    expect(view.status).toBe('pending')
    h.chain.utxoSet = stale
    h.clock.now += 61 * 60_000
    await h.faucet.poll()
    h.chain.status = status

    expect(h.faucet.claimStatus(view.id)).toMatchObject({ status: 'unknown', txid: view.txid })
    expect(h.faucet.status().successfulClaims).toBe(0)
    expect(h.ledger.todayUsage(h.clock.now).total).toBe(h.config.payout)
    expect(await code(claim(h, address))).toBe('address_cooldown')
  })

  it('frees the coins of an unknown payout, and the address can claim again after its cooldown', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    const address = someAddress()
    h.chain.broadcastBehaviour = ['ambiguous', 'ambiguous']
    const view = await claim(h, address)
    h.clock.now += 61 * 60_000
    await h.faucet.poll()
    expect(h.faucet.claimStatus(view.id).status).toBe('unknown')
    expect(h.ledger.pending(10)).toHaveLength(0)
    expect(h.ledger.reservedOutpoints().size).toBe(1)
    h.clock.now += 31 * 60_000
    await h.faucet.poll()
    expect(h.ledger.reservedOutpoints().size).toBe(0)
    expect((await claim(h)).status).toBe('sent')
    h.clock.now += 23 * 3_600_000
    expect((await claim(h, address)).status).toBe('sent')
  })

  it('keeps paying when only the contribution source is down', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    h.chain.addressTransactions = async () => { throw new ChainError('Dashscan is down', 'unavailable') }
    for (let i = 0; i < 4; i++) {
      h.clock.now += 5 * 60_000
      await h.faucet.poll()
    }
    expect(h.faucet.status().availability).toBe('available')
    expect((await claim(h)).status).toBe('sent')
  })

  it('opens the circuit breaker after repeated data source failures', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    h.chain.unavailable = true
    for (let i = 0; i < 3; i++) expect(await code(claim(h))).toBe('degraded')
    h.chain.unavailable = false
    expect(await code(claim(h))).toBe('degraded')
    expect(h.faucet.status().availability).toBe('degraded')
    // The next successful poll closes the breaker before its cooldown ends
    await h.faucet.poll()
    expect(h.faucet.status().availability).toBe('available')
    expect((await claim(h)).status).toBe('sent')
  })

  it('honours the kill switch', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    await h.faucet.setPaused(true)
    expect(await code(claim(h))).toBe('paused')
    await h.faucet.setPaused(false)
    expect((await claim(h)).status).toBe('sent')
  })
})

describe('community contributions', () => {
  const donation = (h: Harness, n: number, amount: number, from: string[], chainLocked = true): void => {
    h.chain.history.push({ txid: txid(n), confirmations: 1, chainLocked, inputAddresses: from, sendersListed: true, outputs: [{ index: 1, address: h.key.address, amount }] })
    h.chain.outputsByTx.set(txid(n), [{ index: 1, address: h.key.address, amount }])
  }

  it('counts a final contribution once and matches it', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    donation(h, 1, 1 * DASH, [someAddress()])
    await h.faucet.poll()
    await h.faucet.poll()
    expect(h.faucet.status()).toMatchObject({
      communityContributions: 1 * DASH,
      matchingContributions: 4 * DASH,
      remaining: { community: 1 * DASH, matched: 4 * DASH }
    })
  })

  it('waits for finality', async () => {
    const h = harness()
    donation(h, 2, 1 * DASH, [someAddress()], false)
    await h.faucet.poll()
    expect(h.faucet.status().communityContributions).toBe(0)
  })

  it('ignores payouts, change and reserve refills', async () => {
    const reserve = someAddress()
    const h = harness({ RESERVE_ADDRESSES: reserve })
    donation(h, 3, 5 * DASH, [h.key.address])
    donation(h, 4, 100 * DASH, [reserve])
    await h.faucet.poll()
    expect(h.faucet.status().communityContributions).toBe(0)
  })

  it('ignores an amount the second data source does not confirm', async () => {
    const h = harness()
    donation(h, 5, 1 * DASH, [someAddress()])
    h.chain.outputsByTx.set(txid(5), [{ index: 1, address: h.key.address, amount: 0.1 * DASH }])
    await h.faucet.poll()
    expect(h.faucet.status().communityContributions).toBe(0)
  })

  it('waits until the senders of a transaction are listed', async () => {
    const h = harness({ RESERVE_ADDRESSES: '' })
    const id = txid(7000)
    const outputs = [{ index: 0, address: h.key.address, amount: 50 * DASH }]
    h.chain.outputsByTx.set(id, outputs)
    h.chain.history = [{ txid: id, confirmations: 10, chainLocked: true, inputAddresses: [], sendersListed: false, outputs }]
    await h.faucet.poll()
    expect(h.faucet.status()).toMatchObject({ communityContributions: 0, matchingContributions: 0 })
    h.chain.history = [{ txid: id, confirmations: 11, chainLocked: true, inputAddresses: [someAddress()], sendersListed: true, outputs }]
    await h.faucet.poll()
    expect(h.faucet.status()).toMatchObject({ communityContributions: 50 * DASH })
  })

  it('caps matching per transaction, not per output', async () => {
    const h = harness()
    const id = txid(7001)
    const outputs = [0, 1, 2].map(index => ({ index, address: h.key.address, amount: 2 * DASH }))
    h.chain.outputsByTx.set(id, outputs)
    h.chain.history = [{ txid: id, confirmations: 10, chainLocked: true, inputAddresses: [someAddress()], sendersListed: true, outputs }]
    await h.faucet.poll()
    // 8 + 8 + 4 instead of 24
    expect(h.faucet.status()).toMatchObject({ communityContributions: 6 * DASH, matchingContributions: 20 * DASH })
  })

  it('limits matching to its own budget', async () => {
    const h = harness({ MATCHING_BUDGET_DASH: '6' })
    donation(h, 6, 1 * DASH, [someAddress()])
    donation(h, 7, 1 * DASH, [someAddress()])
    donation(h, 8, 1 * DASH, [someAddress()])
    await h.faucet.poll()
    const status = h.faucet.status() as { matchingContributions: number, communityContributions: number, matching: { remaining: number } }
    expect(status.communityContributions).toBe(3 * DASH)
    expect(status.matchingContributions).toBe(6 * DASH)
    expect(status.matching.remaining).toBe(0)
  })

  it('does not match coins returned from an address that received a payout', async () => {
    const h = harness()
    fund(h, 10 * DASH)
    const address = someAddress()
    await claim(h, address)
    donation(h, 9, 1 * DASH, [address])
    await h.faucet.poll()
    expect(h.faucet.status()).toMatchObject({ communityContributions: 1 * DASH, matchingContributions: 0 })
  })

  it('spends contributed budget after the free budget, keeps it across the daily reset and obeys the absolute limit', async () => {
    const h = harness({ FREE_DAILY_DASH: '0.5', HOURLY_LIMIT_DASH: '1', ABSOLUTE_DAILY_DASH: '1' })
    fund(h, 50 * DASH)
    donation(h, 10, 10 * DASH, [someAddress()])
    await h.faucet.poll()

    await claim(h) // free
    await claim(h) // community
    expect(await code(claim(h))).toBe('hourly_limit')
    h.clock.now += 3_600_000
    expect(await code(claim(h))).toBe('daily_limit')

    const before = (h.faucet.status() as { remaining: { community: number, matched: number } }).remaining
    expect(before.community).toBe(9.5 * DASH)

    h.clock.now += 24 * 3_600_000
    const after = h.faucet.status() as { remaining: { free: number, community: number, matched: number } }
    expect(after.remaining.free).toBe(0.5 * DASH)
    expect(after.remaining.community).toBe(9.5 * DASH)
    expect(after.remaining.matched).toBe(before.matched)
  })

  it('accepts an external credit once per reference', async () => {
    const h = harness()
    expect(await h.faucet.creditExternal('invoice-1', 'test', 2 * DASH)).toBe(true)
    expect(await h.faucet.creditExternal('invoice-1', 'test', 2 * DASH)).toBe(false)
    expect(h.faucet.status()).toMatchObject({ sponsoredContributions: 2 * DASH, remaining: { sponsored: 2 * DASH } })
  })
})

describe('configuration', () => {
  it('reports not_configured without a hot wallet key', async () => {
    const h = harness({}, { key: null })
    expect(h.faucet.status().availability).toBe('not_configured')
    expect(await code(claim(h))).toBe('not_configured')
  })
})
