// Strategy v2 decision logic. Pure functions only (no network, no orders),
// so every rule can be tested offline and explained in the cycle's output.

export const STRATEGY_VERSION = 'v2'

// Stocktwits mixes in crypto ("BTC.X") and odd tickers; Alpaca rejects a
// whole snapshot batch if one symbol is malformed.
// ".X" is Stocktwits crypto (BTC.X), not a share class.
const SYMBOL_PATTERN = /^[A-Z]{1,5}(\.[A-WYZ])?$/
export function isTradableSymbol(symbol) {
  return SYMBOL_PATTERN.test(symbol)
}

// Leveraged, inverse and volatility products decay by design and gap hard.
// They were among v1's worst losers (UVXY, NVDL).
const BLOCKED_SYMBOLS = new Set([
  'UVXY', 'UVIX', 'SVXY', 'SVIX', 'VXX', 'VIXY', 'VIXM', 'TQQQ', 'SQQQ', 'SPXL', 'SPXS', 'SPXU', 'UPRO',
  'SOXL', 'SOXS', 'TNA', 'TZA', 'LABU', 'LABD', 'FAS', 'FAZ', 'NUGT', 'DUST', 'JNUG', 'JDST', 'BOIL',
  'KOLD', 'UCO', 'SCO', 'NVDL', 'NVDU', 'NVDD', 'NVDQ', 'TSLL', 'TSLQ', 'TSLZ', 'TSLS', 'MSTU', 'MSTX',
  'MSTZ', 'CONL', 'AMDL', 'FNGU', 'FNGD', 'BITX', 'SBIT', 'ETHU', 'YINN', 'YANG', 'TMF', 'TMV',
])
const BLOCKED_NAME = /\b(2x|3x|1\.5x|-1x|-2x|-3x|ultra|ultrapro|ultrashort|leveraged|inverse|bear|bull|short)\b|volatility|\bvix\b/i

export function isExcludedInstrument(symbol, assetName = '') {
  if (BLOCKED_SYMBOLS.has(symbol)) return 'leveraged/inverse/volatility fund'
  if (BLOCKED_NAME.test(assetName)) return 'leveraged/inverse/volatility fund'
  return null
}

export function sma(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null
}

// Average True Range over the last `period` completed daily bars.
export function atr(bars, period = 14) {
  if (bars.length < period + 1) return null
  const trs = []
  for (let i = 1; i < bars.length; i++) {
    const { h, l } = bars[i]
    const prevClose = bars[i - 1].c
    trs.push(Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose)))
  }
  return sma(trs.slice(-period))
}

// Daily bars for `today` (ET date) may already include a partial bar.
export function completedBars(bars, todayEt) {
  return bars.filter((b) => b.t.slice(0, 10) < todayEt)
}

// "HH:MM" of an ISO timestamp that already carries the ET offset
// (Alpaca's clock does), in minutes since midnight.
function minutesOf(hhmm) {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

export function sessionInfo(clockTimestamp, tradingDay) {
  const nowMin = minutesOf(clockTimestamp.slice(11, 16))
  const openMin = minutesOf(tradingDay?.open || '09:30')
  const closeMin = minutesOf(tradingDay?.close || '16:00')
  const length = closeMin - openMin
  const sinceOpen = nowMin - openMin
  return {
    todayEt: clockTimestamp.slice(0, 10),
    minutesSinceOpen: sinceOpen,
    minutesToClose: closeMin - nowMin,
    elapsedFraction: Math.min(1, Math.max(0, sinceOpen / length)),
  }
}

export function entryWindowOpen(session, config) {
  if (session.minutesSinceOpen < config.skipFirstMinutes) {
    return `too early: first ${config.skipFirstMinutes} min after the open are skipped`
  }
  if (session.minutesToClose < config.skipLastMinutes) {
    return `too late: no new buys in the last ${config.skipLastMinutes} min`
  }
  return null
}

// Market regime: only buy when the broad market isn't falling apart.
export function regimeCheck({ spyPrice, spyBars, spyChangePct, vixyPrice, vixyBars }, config) {
  const reasons = []
  const spySma = sma(spyBars.slice(-config.regimeSmaDays).map((b) => b.c))
  if (spySma && spyPrice < spySma) {
    reasons.push(`S&P 500 (SPY ${spyPrice.toFixed(2)}) is below its ${config.regimeSmaDays}-day average (${spySma.toFixed(2)})`)
  }
  if (spyChangePct !== null && spyChangePct <= -config.regimeMaxSpyDrop) {
    reasons.push(`S&P 500 is down ${(spyChangePct * 100).toFixed(1)}% today`)
  }
  const vixySma = sma(vixyBars.slice(-20).map((b) => b.c))
  if (vixySma && vixyPrice && vixyPrice > vixySma * (1 + config.fearSpikePct)) {
    reasons.push(`market fear is spiking (VIXY ${((vixyPrice / vixySma - 1) * 100).toFixed(0)}% above its 20-day average)`)
  }
  return { ok: reasons.length === 0, reasons, spySma }
}

export function dailyLossCheck(account, config) {
  const equity = Number(account.equity)
  const lastEquity = Number(account.last_equity)
  if (!lastEquity) return { ok: true, dayPct: 0 }
  const dayPct = (equity - lastEquity) / lastEquity
  return {
    ok: dayPct > -config.dailyLossLimitPct,
    dayPct,
    reason: `account is down ${(dayPct * 100).toFixed(2)}% today (limit ${(config.dailyLossLimitPct * 100).toFixed(1)}%)`,
  }
}

// Snapshot-only checks: cheap, run on every trending symbol first.
export function quickScreen(stats, config) {
  if (!stats?.price) return 'no price data'
  if (stats.price < config.minPrice) return `price $${stats.price.toFixed(2)} under $${config.minPrice}`
  if (stats.changePct === null) return 'no prior close'
  if (stats.changePct < config.minDayChangePct) {
    return `up only ${(stats.changePct * 100).toFixed(1)}% today (needs ${(config.minDayChangePct * 100).toFixed(1)}%)`
  }
  if (stats.changePct > config.maxDayChangePct) {
    return `already up ${(stats.changePct * 100).toFixed(1)}% today, too late to chase (max ${(config.maxDayChangePct * 100).toFixed(0)}%)`
  }
  if (stats.vwap && stats.price < stats.vwap) {
    return `trading below today's average price (VWAP $${stats.vwap.toFixed(2)})`
  }
  return null
}

// History checks: needs ~30 completed daily bars.
export function historyScreen(stats, bars, session, config) {
  if (bars.length < 15) return { reject: 'not enough price history' }
  const avgVol = sma(bars.slice(-20).map((b) => b.v))
  const avgClose = sma(bars.slice(-20).map((b) => b.c))
  const avgDollarVol = avgVol * avgClose
  if (avgDollarVol < config.minAvgDollarVolume) {
    return { reject: `too thinly traded (avg $${Math.round(avgDollarVol).toLocaleString()}/day on IEX)` }
  }
  // Volume so far today vs. what a normal day would have done by now.
  const expectedSoFar = avgVol * Math.max(session.elapsedFraction, 0.15)
  const relVolume = expectedSoFar ? stats.volume / expectedSoFar : 0
  if (relVolume < config.minRelVolume) {
    return { reject: `volume only ${relVolume.toFixed(1)}x normal (needs ${config.minRelVolume}x)` }
  }
  const dailyAtr = atr(bars)
  if (!dailyAtr) return { reject: 'could not measure volatility' }
  return { relVolume, atr: dailyAtr }
}

// Stop distance from volatility, clamped so it's never absurdly tight or wide.
export function stopDistance(price, dailyAtr, config) {
  const raw = dailyAtr * config.atrStopMultiple
  return Math.min(Math.max(raw, price * config.minStopPct), price * config.maxStopPct)
}

// Risk-based sizing: lose ~riskPerTradePct of equity if the stop is hit,
// capped by a maximum share of the account and available buying power.
export function positionSize({ equity, buyingPower, price, riskPerShare }, config) {
  const byRisk = (equity * config.riskPerTradePct) / riskPerShare
  const byCap = (equity * config.maxPositionPct) / price
  const byCash = (buyingPower * 0.95) / price
  return Math.max(0, Math.floor(Math.min(byRisk, byCap, byCash)))
}

export function weekdaysBetween(fromIso, toIso) {
  const start = new Date(fromIso)
  const end = new Date(toIso)
  let days = 0
  const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()))
  const last = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate())
  while (d.getTime() < last) {
    d.setUTCDate(d.getUTCDate() + 1)
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) days++
  }
  return days
}

// What to do with an open bot position this cycle. Returns one action.
export function managePosition({ plan, qty, price, vwap, trending, partialTaken, nowIso }, config) {
  const r = plan.riskPerShare
  const gainR = (price - plan.entryPrice) / r
  const held = weekdaysBetween(plan.timestamp, nowIso)

  if (!partialTaken && gainR >= config.partialAtR && qty >= 2) {
    return { action: 'partial', sellQty: Math.floor(qty / 2), reason: `Reached +${config.partialAtR}R: sold half, trailing the rest` }
  }
  if (!partialTaken && held >= config.maxHoldDays) {
    return { action: 'close', reason: `Time stop: no progress after ${config.maxHoldDays} trading days` }
  }
  if (partialTaken && held >= config.maxRunnerDays) {
    return { action: 'close', reason: `Time stop: runner held ${config.maxRunnerDays} trading days` }
  }
  if (!partialTaken && !trending && vwap && price < vwap) {
    return { action: 'close', reason: 'Lost momentum: off the trending list and below VWAP' }
  }
  return { action: 'hold' }
}
