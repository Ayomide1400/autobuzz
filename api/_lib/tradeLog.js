import { readJson, writeJson } from './githubState.js'

const STATE_PATH = 'state/trade-log.json'

export async function getTradeLog() {
  const state = await readJson(STATE_PATH, { events: [] })
  return state.events || []
}

export async function appendTradeEvents(newEvents) {
  if (newEvents.length === 0) return
  const events = await getTradeLog()
  const merged = [...events, ...newEvents]
  await writeJson(
    STATE_PATH,
    { events: merged },
    `chore: log ${newEvents.length} trade event(s)`,
  )
}

// The most recent still-open buy per symbol: a buy counts as "open" until
// a later full (non-partial) sell references it via matchedBuyId. Only one
// lot per symbol is ever held, so "most recent" is unambiguous.
export function getOpenBuys(events) {
  const matchedBuyIds = new Set(
    events.filter((e) => e.kind === 'sell' && !e.partial).map((e) => e.matchedBuyId),
  )
  const openBuysBySymbol = {}
  for (const e of events) {
    if (e.kind !== 'buy' || matchedBuyIds.has(e.id)) continue
    if (!openBuysBySymbol[e.symbol] || new Date(e.timestamp) > new Date(openBuysBySymbol[e.symbol].timestamp)) {
      openBuysBySymbol[e.symbol] = e
    }
  }
  return openBuysBySymbol
}

// Shares already sold from a buy via partial exits.
export function partialQtySold(events, buyId) {
  return events
    .filter((e) => e.kind === 'sell' && e.partial && e.matchedBuyId === buyId)
    .reduce((sum, e) => sum + Number(e.qty || 0), 0)
}

export function forStrategy(events, version) {
  return events.filter((e) => (e.strategy || 'v1') === version)
}

// One "trade" = a buy plus every sell that closed part or all of it. Win
// rate and averages are per trade, so a partial exit isn't double-counted.
function closedTrades(events) {
  const byBuy = new Map()
  for (const e of events) {
    if (e.kind !== 'sell') continue
    const key = e.matchedBuyId || e.id
    const t = byBuy.get(key) || { pl: 0, closed: false, timestamp: e.timestamp }
    t.pl += Number(e.realizedPl) || 0
    if (!e.partial) {
      t.closed = true
      t.timestamp = e.timestamp
    }
    byBuy.set(key, t)
  }
  return [...byBuy.values()].filter((t) => t.closed)
}

export function computeWinLossSizes(events) {
  const trades = closedTrades(events)
  const wins = trades.filter((t) => t.pl > 0).map((t) => t.pl)
  const losses = trades.filter((t) => t.pl < 0).map((t) => t.pl)
  return {
    avgWin: wins.length ? wins.reduce((a, b) => a + b, 0) / wins.length : null,
    avgLoss: losses.length ? losses.reduce((a, b) => a + b, 0) / losses.length : null,
  }
}

// Standard risk-adjusted metrics from a daily equity curve — the same
// numbers any real evaluation of a strategy would ask for, not just raw
// P/L. Needs at least a few days of snapshots to mean anything.
export function computeRiskMetrics(equityHistory) {
  if (equityHistory.length < 3) return { maxDrawdownPct: null, sharpeRatio: null }

  const values = equityHistory.map((s) => s.equity)
  let peak = values[0]
  let maxDrawdown = 0
  for (const v of values) {
    if (v > peak) peak = v
    maxDrawdown = Math.max(maxDrawdown, (peak - v) / peak)
  }

  const dailyReturns = []
  for (let i = 1; i < values.length; i++) {
    dailyReturns.push((values[i] - values[i - 1]) / values[i - 1])
  }
  const mean = dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length
  const variance = dailyReturns.reduce((a, b) => a + (b - mean) ** 2, 0) / dailyReturns.length
  const stdev = Math.sqrt(variance)

  return {
    maxDrawdownPct: maxDrawdown,
    sharpeRatio: stdev > 0 ? (mean / stdev) * Math.sqrt(252) : null,
  }
}

export function summarize(events) {
  const trades = closedTrades(events)
  const wins = trades.filter((t) => t.pl > 0).length
  let cumulative = 0
  const series = events
    .filter((e) => e.kind === 'sell')
    .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp))
    .map((e) => {
      cumulative += Number(e.realizedPl) || 0
      return { timestamp: e.timestamp, symbol: e.symbol, realizedPl: Number(e.realizedPl) || 0, cumulative }
    })

  // Average result per closed trade: the single number that says whether
  // the rules have an edge (positive) or not (negative).
  const expectancy = trades.length ? trades.reduce((a, t) => a + t.pl, 0) / trades.length : null

  return {
    closedCount: trades.length,
    winCount: wins,
    winRate: trades.length ? wins / trades.length : null,
    totalRealizedPl: cumulative,
    expectancy,
    series,
  }
}

// Plain categories for every exit reason the bot has ever written (v1 + v2).
export function exitCategory(reason = '') {
  if (/^Reached \+/i.test(reason)) return 'Took half profit'
  if (/trailing stop/i.test(reason)) return 'Trailing stop'
  if (/stop-loss|below the stop/i.test(reason)) return 'Stop-loss'
  if (/take-profit/i.test(reason)) return 'Take-profit'
  if (/time stop/i.test(reason)) return 'Time stop'
  if (/lost momentum|dropped off the trending/i.test(reason)) return 'Momentum faded'
  if (/old fractional/i.test(reason)) return 'v1 cleanup'
  return 'Other'
}

// What each kind of exit has actually earned or cost.
export function exitBreakdown(events) {
  const rows = {}
  for (const e of events) {
    if (e.kind !== 'sell') continue
    const cat = exitCategory(e.reason)
    const r = (rows[cat] ||= { category: cat, count: 0, wins: 0, totalPl: 0 })
    const pl = Number(e.realizedPl) || 0
    r.count++
    r.totalPl += pl
    if (pl > 0) r.wins++
  }
  return Object.values(rows)
    .map((r) => ({ ...r, avgPl: r.totalPl / r.count, totalPl: Number(r.totalPl.toFixed(2)) }))
    .sort((a, b) => b.count - a.count)
}
