import { requireAdmin } from './_lib/adminAuth.js'
import { getMarketClock } from './_lib/alpaca.js'
import { getHeartbeat } from './_lib/heartbeat.js'
import { isAutoTradingEnabled, setAutoTradingEnabled } from './_lib/tradingStatus.js'

const STALE_MS = 45 * 60_000

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const [enabled, clock, heartbeat] = await Promise.all([
        isAutoTradingEnabled(),
        getMarketClock(),
        getHeartbeat().catch(() => null),
      ])
      const ageMs = heartbeat?.at ? Date.now() - new Date(heartbeat.at).getTime() : null

      let health
      if (enabled === false) health = 'paused'
      else if (!clock.is_open) health = 'closed'
      else if (ageMs !== null && ageMs <= STALE_MS) health = 'running'
      else health = 'stale'

      res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=30')
      res.status(200).json({
        enabled,
        health,
        marketOpen: clock.is_open,
        nextOpen: clock.next_open,
        nextClose: clock.next_close,
        heartbeat,
      })
      return
    }

    if (req.method === 'POST') {
      if (!requireAdmin(req, res)) return
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {}
      const enabled = Boolean(body.enabled)
      await setAutoTradingEnabled(enabled)
      res.status(200).json({ enabled })
      return
    }

    res.status(405).json({ error: 'Method not allowed' })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
}
