import { timingSafeEqual } from 'node:crypto'

// Every endpoint that changes something (places a trade, pauses the bot,
// edits strategy settings or the watchlist) is gated on ADMIN_KEY. Reads
// stay public so the dashboard loads without signing in.
//
// Fails closed: if ADMIN_KEY isn't configured, writes are refused rather
// than silently left open.
export function requireAdmin(req, res) {
  const expected = process.env.ADMIN_KEY
  if (!expected) {
    res.status(503).json({ error: 'ADMIN_KEY is not configured on the server' })
    return false
  }
  const given = String(req.headers['x-admin-key'] || '')
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    res.status(401).json({ error: 'Admin key required' })
    return false
  }
  return true
}

// Non-responding variant, for endpoints that accept either secret.
export function isAdmin(req) {
  const expected = process.env.ADMIN_KEY
  if (!expected) return false
  const a = Buffer.from(String(req.headers['x-admin-key'] || ''))
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
