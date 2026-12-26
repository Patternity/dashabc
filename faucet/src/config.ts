// Faucet parameters. Amounts are configured in DASH strings (wrangler vars) and
// converted once to integer duffs; every calculation afterwards uses integers.

export type Network = 'testnet' | 'mainnet'

export interface Env {
  FAUCET: DurableObjectNamespace
  // Secrets
  HOT_WALLET_WIF?: string
  TURNSTILE_SECRET?: string
  ADMIN_TOKEN?: string
  // Vars
  ALLOWED_ORIGINS?: string
  TURNSTILE_HOSTNAMES?: string
  FAUCET_PAUSED?: string
  PAYOUT_DASH?: string
  FREE_DAILY_DASH?: string
  HOURLY_LIMIT_DASH?: string
  ABSOLUTE_DAILY_DASH?: string
  ADDRESS_COOLDOWN_HOURS?: string
  IP_DAILY_CLAIMS?: string
  SUBNET_DAILY_CLAIMS?: string
  MATCHING_MULTIPLIER?: string
  MATCHING_BUDGET_DASH?: string
  MATCHING_CAP_PER_TX_DASH?: string
  MIN_MATCHED_CONTRIBUTION_DASH?: string
  INITIAL_FUNDING_DASH?: string
  RESERVE_ADDRESSES?: string
  INSIGHT_URL?: string
  DASHSCAN_URL?: string
  EXPLORER_TX_URL?: string
  FEE_PER_BYTE?: string
  RUNWAY_WARN_DAYS?: string
}

export const DUFFS_PER_DASH = 100_000_000

/** Parses a decimal DASH amount ("0.5") into integer duffs without floating point */
export function dashToDuffs (value: string): number {
  const match = /^(\d{1,8})(?:\.(\d{1,8}))?$/.exec(value.trim())
  if (match == null) throw new Error(`Invalid DASH amount: ${value}`)
  return Number(match[1]) * DUFFS_PER_DASH + Number((match[2] ?? '').padEnd(8, '0'))
}

export function duffsToDash (duffs: number): string {
  const whole = Math.trunc(duffs / DUFFS_PER_DASH)
  const fraction = String(duffs % DUFFS_PER_DASH).padStart(8, '0').replace(/0+$/, '')
  return fraction === '' ? String(whole) : `${whole}.${fraction}`
}

export interface Config {
  network: Network
  payout: number
  freeDaily: number
  hourlyLimit: number
  absoluteDaily: number
  addressCooldownMs: number
  ipDailyClaims: number
  subnetDailyClaims: number
  matchingMultiplier: number
  matchingBudget: number
  matchingCapPerTx: number
  minMatchedContribution: number
  initialFunding: number
  reserveAddresses: string[]
  allowedOrigins: string[]
  turnstileHostnames: string[]
  insightUrl: string
  dashscanUrl: string
  explorerTxUrl: string
  feePerByte: number
  maxFee: number
  maxInputs: number
  /** Contributions count once their block is ChainLocked or this deep */
  finalConfirmations: number
  breakerThreshold: number
  breakerCooldownMs: number
  /** Unconfirmed broadcasts are sent again after this long */
  rebroadcastAfterMs: number
  /** A payout the explorer still does not show after this long ends as unknown */
  abandonAfterMs: number
  /** The status warns when the hot wallet lasts fewer days than this */
  runwayWarnDays: number
  pausedByEnv: boolean
}

const list = (value: string | undefined): string[] => (value ?? '').split(',').map(item => item.trim()).filter(Boolean)

function integer (value: string | undefined, fallback: number, name: string): number {
  if (value == null || value.trim() === '') return fallback
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`)
  return n
}

const amount = (value: string | undefined, fallback: string): number => dashToDuffs(value ?? fallback)

export function loadConfig (env: Env): Config {
  const config: Config = {
    network: 'testnet',
    payout: amount(env.PAYOUT_DASH, '0.5'),
    freeDaily: amount(env.FREE_DAILY_DASH, '10'),
    hourlyLimit: amount(env.HOURLY_LIMIT_DASH, '2'),
    absoluteDaily: amount(env.ABSOLUTE_DAILY_DASH, '30'),
    addressCooldownMs: integer(env.ADDRESS_COOLDOWN_HOURS, 24, 'ADDRESS_COOLDOWN_HOURS') * 3_600_000,
    ipDailyClaims: integer(env.IP_DAILY_CLAIMS, 2, 'IP_DAILY_CLAIMS'),
    subnetDailyClaims: integer(env.SUBNET_DAILY_CLAIMS, 6, 'SUBNET_DAILY_CLAIMS'),
    matchingMultiplier: integer(env.MATCHING_MULTIPLIER, 5, 'MATCHING_MULTIPLIER'),
    matchingBudget: amount(env.MATCHING_BUDGET_DASH, '200'),
    matchingCapPerTx: amount(env.MATCHING_CAP_PER_TX_DASH, '20'),
    minMatchedContribution: amount(env.MIN_MATCHED_CONTRIBUTION_DASH, '0.1'),
    initialFunding: amount(env.INITIAL_FUNDING_DASH, '1000'),
    reserveAddresses: list(env.RESERVE_ADDRESSES),
    allowedOrigins: list(env.ALLOWED_ORIGINS ?? 'https://dashabc.page'),
    turnstileHostnames: list(env.TURNSTILE_HOSTNAMES ?? 'dashabc.page'),
    insightUrl: (env.INSIGHT_URL ?? 'https://insight.testnet.networks.dash.org/insight-api').replace(/\/$/, ''),
    dashscanUrl: (env.DASHSCAN_URL ?? 'https://testnet.dashscan.pshenmic.dev').replace(/\/$/, ''),
    explorerTxUrl: env.EXPLORER_TX_URL ?? 'https://insight.testnet.networks.dash.org/insight/tx/{txid}',
    feePerByte: integer(env.FEE_PER_BYTE, 1, 'FEE_PER_BYTE'),
    maxFee: 100_000,
    maxInputs: 50,
    finalConfirmations: 6,
    breakerThreshold: 3,
    breakerCooldownMs: 10 * 60_000,
    rebroadcastAfterMs: 10 * 60_000,
    abandonAfterMs: 60 * 60_000,
    runwayWarnDays: integer(env.RUNWAY_WARN_DAYS, 3, 'RUNWAY_WARN_DAYS'),
    pausedByEnv: env.FAUCET_PAUSED === 'true'
  }

  if (config.matchingMultiplier < 1) throw new Error('MATCHING_MULTIPLIER must be at least 1')
  if (config.payout <= 0 || config.payout > config.hourlyLimit || config.hourlyLimit > config.absoluteDaily) {
    throw new Error('Limits must satisfy 0 < payout <= hourly limit <= absolute daily limit')
  }
  if (config.feePerByte < 1) throw new Error('FEE_PER_BYTE must be at least 1')

  return config
}
