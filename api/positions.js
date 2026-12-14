import { getPositions, getBotOwnedSymbols } from './_lib/alpaca.js'
import { getTradeLog, getOpenBuys, partialQtySold } from './_lib/tradeLog.js'

export default async function handler(req, res) {
  try {
    const [positions, taggedSymbols, events] = await Promise.all([
      getPositions(),
      getBotOwnedSymbols(),
      getTradeLog().catch(() => []),
    ])
    const openBuys = getOpenBuys(events)

    res.status(200).json({
      positions: positions.map((p) => {
        const buy = openBuys[p.symbol]
        const isBotOwned = taggedSymbols.has(p.symbol) || Boolean(buy)
        const plan =
          buy?.riskPerShare
            ? {
                entryPrice: buy.price,
                stopPrice: buy.stopPrice,
                riskPerShare: buy.riskPerShare,
                // Progress in "R": +1R = gained what was risked.
                rMultiple: (Number(p.current_price) - buy.price) / buy.riskPerShare,
                partialTaken: partialQtySold(events, buy.id) > 0,
                openedAt: buy.timestamp,
                reason: buy.reason,
                sector: buy.sector || null,
              }
            : null
        return {
          symbol: p.symbol,
          qty: p.qty,
          avgEntryPrice: p.avg_entry_price,
          currentPrice: p.current_price,
          marketValue: p.market_value,
          unrealizedPl: p.unrealized_pl,
          unrealizedPlPct: p.unrealized_plpc,
          isBotOwned,
          plan,
        }
      }),
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
}
