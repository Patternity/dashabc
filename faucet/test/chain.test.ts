import { describe, expect, it } from 'vitest'
import { PublicChainSource } from '../src/chain'
import { txid } from './helpers'

describe('Dashscan transaction list', () => {
  const listed = async (type: string, vIn: Array<{ address: string | null }> | null): Promise<unknown> => {
    const tx = { hash: txid(1), type, confirmations: 3, blockHeight: 100, chainLocked: true, vIn, vOut: [] }
    const fetcher = async (): Promise<Response> => new Response(JSON.stringify({ resultSet: [tx] }))
    const [entry] = await new PublicChainSource('https://insight.test', 'https://dashscan.test', fetcher as typeof fetch).addressTransactions('yTest')
    return { senders: entry.inputAddresses, listed: entry.sendersListed }
  }

  it('reports whether every sender is listed', async () => {
    expect(await listed('CLASSIC', [{ address: 'yA' }, { address: 'yB' }])).toEqual({ senders: ['yA', 'yB'], listed: true })
    expect(await listed('CLASSIC', [{ address: null }, { address: 'yB' }])).toEqual({ senders: ['yB'], listed: false })
    expect(await listed('CLASSIC', [{ address: '' }, { address: 'yB' }])).toEqual({ senders: ['yB'], listed: false })
    expect(await listed('CLASSIC', null)).toEqual({ senders: [], listed: false })
  })

  it('does not wait for a sender of Platform withdrawals and block rewards', async () => {
    expect(await listed('ASSET_UNLOCK', null)).toEqual({ senders: [], listed: true })
    expect(await listed('COINBASE', [{ address: null }])).toEqual({ senders: [], listed: true })
  })
})
