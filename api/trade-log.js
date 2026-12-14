import { getTradeLog, summarize, computeWinLossSizes, computeRiskMetrics, forStrategy, exitBreakdown } from './_lib/tradeLog.js'
import { getEquityHistory } from './_lib/equityHistory.js'
import { STRATEGY_VERSION } from './_lib/strategy.js'

export default async function handler(req, res) {
  try {
    const events = await getTradeLog()
    const sorted = events.slice().sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    const equityHistory = await getEquityHistory().catch(() => [])

    // Headline numbers cover the current rules only; the old v1 results
    // (Sept-Dec 2026, $35 positions) are reported separately, not mixed in.
    const current = forStrategy(events, STRATEGY_VERSION)
    const firstCurrent = current.map((e) => e.timestamp).sort()[0]
    const currentEquity = firstCurrent
      ? equityHistory.filter((s) => s.date >= firstCurrent.slice(0, 10))
      : []

    const summary = {
      strategy: STRATEGY_VERSION,
      since: firstCurrent || null,
      ...summarize(current),
      ...computeWinLossSizes(current),
      ...computeRiskMetrics(currentEquity),
      byExit: exitBreakdown(current),
    }
    const legacy = forStrategy(events, 'v1')
    const legacySummary = { ...summarize(legacy), ...computeWinLossSizes(legacy), byExit: exitBreakdown(legacy) }
    delete legacySummary.series

    res.status(200).json({ events: sorted, summary, legacySummary })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
}
