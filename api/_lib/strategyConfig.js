import { readJson, writeJson } from './githubState.js'

const STATE_PATH = 'state/strategy-config.json'

// Strategy v2 (Dec 2026). Every value is editable in Settings within BOUNDS.
export const DEFAULTS = {
  // Sizing: lose ~0.5% of the account if a stop is hit; no position over 10%.
  riskPerTradePct: 0.005,
  maxPositionPct: 0.1,
  maxOpenPositions: 6,
  maxPerSector: 2,

  // Entry
  minPrice: 5,
  minDayChangePct: 0.02,
  maxDayChangePct: 0.15,
  minRelVolume: 2,
  minAvgDollarVolume: 300_000, // IEX feed only (~2% of US volume): ~$15M+/day overall
  skipFirstMinutes: 15,
  skipLastMinutes: 30,
  earningsBlackoutDays: 2,

  // Exits
  atrStopMultiple: 1.5,
  minStopPct: 0.03,
  maxStopPct: 0.12,
  partialAtR: 1,
  maxHoldDays: 3,
  maxRunnerDays: 10,

  // Market-wide guards
  regimeSmaDays: 20,
  regimeMaxSpyDrop: 0.015,
  fearSpikePct: 0.15,
  dailyLossLimitPct: 0.015,
}

const BOUNDS = {
  riskPerTradePct: [0.001, 0.02],
  maxPositionPct: [0.02, 0.25],
  maxOpenPositions: [1, 15],
  maxPerSector: [1, 15],
  minPrice: [1, 100],
  minDayChangePct: [0, 0.15],
  maxDayChangePct: [0.03, 0.5],
  minRelVolume: [0, 10],
  minAvgDollarVolume: [0, 10_000_000],
  skipFirstMinutes: [0, 120],
  skipLastMinutes: [0, 120],
  earningsBlackoutDays: [0, 10],
  atrStopMultiple: [0.5, 5],
  minStopPct: [0.01, 0.2],
  maxStopPct: [0.02, 0.3],
  partialAtR: [0.5, 5],
  maxHoldDays: [1, 30],
  maxRunnerDays: [1, 60],
  regimeSmaDays: [5, 200],
  regimeMaxSpyDrop: [0.005, 0.1],
  fearSpikePct: [0.05, 1],
  dailyLossLimitPct: [0.005, 0.1],
}

export async function getStrategyConfig() {
  const stored = await readJson(STATE_PATH, {})
  const merged = { ...DEFAULTS }
  for (const key of Object.keys(DEFAULTS)) {
    if (stored[key] !== undefined) merged[key] = stored[key]
  }
  return merged
}

export async function setStrategyConfig(partial) {
  const current = await getStrategyConfig()
  const next = { ...current }

  for (const [key, [min, max]] of Object.entries(BOUNDS)) {
    if (partial[key] === undefined) continue
    const num = Number(partial[key])
    if (!Number.isFinite(num)) continue
    next[key] = Math.min(max, Math.max(min, num))
  }

  await writeJson(STATE_PATH, next, 'chore: update strategy settings')
  return next
}
