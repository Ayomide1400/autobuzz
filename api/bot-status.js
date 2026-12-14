import { getMarketClock } from './_lib/alpaca.js'
import { getHeartbeat } from './_lib/heartbeat.js'
import { isAutoTradingEnabled } from './_lib/tradingStatus.js'

// Heartbeats are written at most every 30 min while trading, so anything
// older than this during market hours means the scheduler isn't firing.
const STALE_MS = 45 * 60_000

export default async function handler(req, res) {
  try {
    const [clock, heartbeat, enabled] = await Promise.all([
      getMarketClock(),
      getHeartbeat().catch(() => null),
      isAutoTradingEnabled().catch(() => null),
    ])
    const ageMs = heartbeat?.at ? Date.now() - new Date(heartbeat.at).getTime() : null

    let health
    if (enabled === false) health = 'paused'
    else if (!clock.is_open) health = 'closed'
    else if (ageMs !== null && ageMs <= STALE_MS) health = 'running'
    else health = 'stale'

    res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=30')
    res.status(200).json({
      health,
      enabled,
      marketOpen: clock.is_open,
      nextOpen: clock.next_open,
      nextClose: clock.next_close,
      heartbeat,
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
}
