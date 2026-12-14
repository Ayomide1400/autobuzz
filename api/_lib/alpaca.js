const BASE_URL = process.env.ALPACA_BASE_URL || 'https://paper-api.alpaca.markets'
const DATA_BASE_URL = 'https://data.alpaca.markets'
// This account's data entitlement is the IEX feed (~2% of US volume). Use it
// explicitly everywhere so volume comparisons are like-for-like.
const DATA_FEED = process.env.ALPACA_DATA_FEED || 'iex'

export const ORDER_TAG_PREFIX = 'buzz-'
export const NOTIONAL_PER_TRADE = 35
export const MAX_OPEN_POSITIONS = 5
export const TAKE_PROFIT_PCT = 0.1
export const STOP_LOSS_PCT = 0.05
export const MIN_PRICE = 5
export const MIN_VOLUME = 500_000

function headers() {
  return {
    'APCA-API-KEY-ID': process.env.ALPACA_API_KEY_ID,
    'APCA-API-SECRET-KEY': process.env.ALPACA_API_SECRET_KEY,
    'Content-Type': 'application/json',
  }
}

async function alpacaFetch(base, path, options = {}) {
  const res = await fetch(`${base}${path}`, { ...options, headers: headers() })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Alpaca ${options.method || 'GET'} ${path} failed: ${res.status} ${body}`)
  }
  if (res.status === 204) return null
  return res.json()
}

export function getAccount() {
  return alpacaFetch(BASE_URL, '/v2/account')
}

export function getMarketClock() {
  return alpacaFetch(BASE_URL, '/v2/clock')
}

// Full list of tradable US equities — symbol AND company name — so a
// search for "Nvidia" or "Microsoft" resolves to the right ticker instead
// of only working when someone already knows to type NVDA or MSFT.
export function getAssets() {
  return alpacaFetch(BASE_URL, '/v2/assets?status=active&asset_class=us_equity')
}

export function getPositions() {
  return alpacaFetch(BASE_URL, '/v2/positions')
}

export function getOrders({ status = 'all', limit = 100, symbols } = {}) {
  const symbolsParam = symbols?.length ? `&symbols=${encodeURIComponent(symbols.join(','))}` : ''
  return alpacaFetch(BASE_URL, `/v2/orders?status=${status}&limit=${limit}&direction=desc${symbolsParam}`)
}

export function isBotOrder(order) {
  return typeof order.client_order_id === 'string' && order.client_order_id.startsWith(ORDER_TAG_PREFIX)
}

export async function getBotOwnedSymbols() {
  const orders = await getOrders({ status: 'closed', limit: 200 })
  return new Set(
    orders.filter(isBotOrder).filter((o) => o.side === 'buy' && o.status === 'filled').map((o) => o.symbol),
  )
}

// One request for many symbols — a single call regardless of how large the
// trending list is, and reused for price, volume, and % change together.
export async function getSnapshots(symbols) {
  if (symbols.length === 0) return {}
  const res = await alpacaFetch(
    DATA_BASE_URL,
    `/v2/stocks/snapshots?symbols=${encodeURIComponent(symbols.join(','))}&feed=${DATA_FEED}`,
  )
  return res.snapshots || res || {}
}

export function snapshotStats(snapshot) {
  if (!snapshot) return null
  const price = snapshot.latestTrade?.p ?? snapshot.dailyBar?.c ?? null
  const volume = snapshot.dailyBar?.v ?? null
  const prevClose = snapshot.prevDailyBar?.c ?? null
  const todayOpen = snapshot.dailyBar?.o ?? null
  const vwap = snapshot.dailyBar?.vw ?? null
  const changePct = price && prevClose ? (price - prevClose) / prevClose : null
  const changeSinceOpenPct = price && todayOpen ? (price - todayOpen) / todayOpen : null
  return { price, volume, changePct, changeSinceOpenPct, todayOpen, vwap, prevClose }
}

export async function getBars(symbol, { timeframe = '1Day', start, end, limit = 200 } = {}) {
  // Paper/free accounts only have entitlement to the IEX feed — the
  // default (SIP) feed 403s on recent data without an extra subscription.
  const params = new URLSearchParams({ symbols: symbol, timeframe, limit: String(limit), feed: DATA_FEED })
  if (start) params.set('start', start)
  if (end) params.set('end', end)
  const res = await alpacaFetch(DATA_BASE_URL, `/v2/stocks/bars?${params.toString()}`)
  return res.bars?.[symbol] || []
}

export async function getMarketMovers(limit = 10) {
  const res = await alpacaFetch(DATA_BASE_URL, `/v1beta1/screener/stocks/movers?top=${limit}`)
  return { gainers: res.gainers || [], losers: res.losers || [] }
}

export async function getNews(symbol, limit = 8) {
  const params = new URLSearchParams({ limit: String(limit) })
  if (symbol) params.set('symbols', symbol)
  const res = await alpacaFetch(DATA_BASE_URL, `/v1beta1/news?${params.toString()}`)
  return res.news || []
}

// A plain market order — for a human-initiated manual trade, distinct from
// the automated strategy's bracket-protected buys.
export function placeSimpleOrder(symbol, side, notional) {
  return alpacaFetch(BASE_URL, '/v2/orders', {
    method: 'POST',
    body: JSON.stringify({
      symbol,
      side,
      notional: String(notional),
      type: 'market',
      time_in_force: 'day',
      client_order_id: `${ORDER_TAG_PREFIX}manual-${Date.now()}-${symbol}`,
    }),
  })
}

function orderTag(symbol) {
  return `${ORDER_TAG_PREFIX}${Date.now()}-${symbol}`
}

export function placeBracketBuy(symbol, qty, price, takeProfitPct = TAKE_PROFIT_PCT, stopLossPct = STOP_LOSS_PCT) {
  const takeProfit = Number((price * (1 + takeProfitPct)).toFixed(2))
  const stopLoss = Number((price * (1 - stopLossPct)).toFixed(2))
  return alpacaFetch(BASE_URL, '/v2/orders', {
    method: 'POST',
    body: JSON.stringify({
      symbol,
      qty,
      side: 'buy',
      type: 'market',
      time_in_force: 'day',
      order_class: 'bracket',
      take_profit: { limit_price: takeProfit },
      stop_loss: { stop_price: stopLoss },
      client_order_id: orderTag(symbol),
    }),
  })
}

// Liquidates the whole position AND cancels its resting bracket legs —
// the correct way to exit a bracket-protected position manually (a plain
// sell order would conflict with shares already committed to the legs).
export function closePosition(symbol) {
  return alpacaFetch(BASE_URL, `/v2/positions/${symbol}`, { method: 'DELETE' })
}

export async function hasOpenSellOrder(symbol) {
  const orders = await alpacaFetch(BASE_URL, `/v2/orders?status=open&symbols=${encodeURIComponent(symbol)}`)
  return orders.some((o) => o.side === 'sell')
}

// A resting protective stop/OCO order holds its shares as "held_for_orders"
// — closePosition() can't sell them until that hold is released, so this
// must run first when exiting a position for a reason other than the
// order itself triggering (e.g. it dropped off the trending list).
export async function cancelOpenOrders(symbol) {
  const orders = await alpacaFetch(BASE_URL, `/v2/orders?status=open&symbols=${encodeURIComponent(symbol)}`)
  await Promise.all(
    orders.map((o) => alpacaFetch(BASE_URL, `/v2/orders/${o.id}`, { method: 'DELETE' }).catch(() => null)),
  )
}

// Attaches take-profit/stop-loss to a position that doesn't already have
// resting exit orders — used both to self-heal positions bought before
// this protection existed, and as a safety net if a bracket leg ever
// fails to attach on entry.
export function placeProtectiveOco(
  symbol,
  qty,
  entryPrice,
  takeProfitPct = TAKE_PROFIT_PCT,
  stopLossPct = STOP_LOSS_PCT,
) {
  const takeProfit = Number((entryPrice * (1 + takeProfitPct)).toFixed(2))
  const stopLoss = Number((entryPrice * (1 - stopLossPct)).toFixed(2))
  const isFractional = !Number.isInteger(Number(qty))

  // Alpaca only allows simple (single-leg) orders on fractional quantities
  // — no OCO/bracket/OTO. Positions bought via a notional/dollar amount
  // (all pre-bracket legacy buys) are fractional, so they can only get a
  // stop-loss-only order: downside is still capped, it just can't also
  // carry a take-profit leg the way a whole-share buy can.
  if (isFractional) {
    return alpacaFetch(BASE_URL, '/v2/orders', {
      method: 'POST',
      body: JSON.stringify({
        symbol,
        qty,
        side: 'sell',
        type: 'stop',
        stop_price: stopLoss,
        time_in_force: 'day',
        client_order_id: orderTag(symbol),
      }),
    })
  }

  return alpacaFetch(BASE_URL, '/v2/orders', {
    method: 'POST',
    body: JSON.stringify({
      symbol,
      qty,
      side: 'sell',
      type: 'limit',
      time_in_force: 'day',
      order_class: 'oco',
      take_profit: { limit_price: takeProfit },
      stop_loss: { stop_price: stopLoss },
      client_order_id: orderTag(symbol),
    }),
  })
}

// ---------------------------------------------------------------------------
// Strategy v2 order helpers
// ---------------------------------------------------------------------------

export function getAsset(symbol) {
  return alpacaFetch(BASE_URL, `/v2/assets/${encodeURIComponent(symbol)}`)
}

export async function getTradingDay(date) {
  const days = await alpacaFetch(BASE_URL, `/v2/calendar?start=${date}&end=${date}`)
  return days?.[0] || null
}

export function getOrder(id) {
  return alpacaFetch(BASE_URL, `/v2/orders/${id}`)
}

// Market orders on paper fill almost instantly; poll briefly so the log
// records the real fill price instead of a pre-trade estimate.
export async function waitForFill(orderId, { tries = 8, delayMs = 400 } = {}) {
  let order = null
  for (let i = 0; i < tries; i++) {
    order = await getOrder(orderId)
    if (order.status === 'filled') return order
    if (['canceled', 'expired', 'rejected'].includes(order.status)) return order
    await new Promise((r) => setTimeout(r, delayMs))
  }
  return order
}

// Cancelling releases shares held by resting exit orders, but the release
// isn't instant. Wait until nothing is open before selling.
export async function cancelOpenOrdersAndWait(symbol, { tries = 8, delayMs = 400 } = {}) {
  await cancelOpenOrders(symbol)
  for (let i = 0; i < tries; i++) {
    const open = await alpacaFetch(BASE_URL, `/v2/orders?status=open&symbols=${encodeURIComponent(symbol)}`)
    if (open.length === 0) return
    await new Promise((r) => setTimeout(r, delayMs))
  }
}

export async function getOpenOrders(symbol) {
  return alpacaFetch(BASE_URL, `/v2/orders?status=open&symbols=${encodeURIComponent(symbol)}`)
}

// Entry: market buy whose protective stop is attached by Alpaca the moment
// the buy fills (one-triggers-other). GTC so the stop survives overnight,
// unlike the old 'day' bracket legs that silently expired every evening.
export async function placeEntryWithStop(symbol, qty, stopPrice) {
  const body = (tif) =>
    JSON.stringify({
      symbol,
      qty: String(qty),
      side: 'buy',
      type: 'market',
      time_in_force: tif,
      order_class: 'oto',
      stop_loss: { stop_price: Number(stopPrice.toFixed(2)) },
      client_order_id: orderTag(symbol),
    })
  try {
    return await alpacaFetch(BASE_URL, '/v2/orders', { method: 'POST', body: body('gtc') })
  } catch (err) {
    // If GTC isn't accepted for this order, fall back to DAY. The stop leg
    // then expires at the close, and the next run's self-heal replaces it
    // with a GTC stop.
    if (!/time_in_force|tif/i.test(err.message)) throw err
    return alpacaFetch(BASE_URL, '/v2/orders', { method: 'POST', body: body('day') })
  }
}

export function placeStop(symbol, qty, stopPrice) {
  return alpacaFetch(BASE_URL, '/v2/orders', {
    method: 'POST',
    body: JSON.stringify({
      symbol,
      qty: String(qty),
      side: 'sell',
      type: 'stop',
      stop_price: Number(stopPrice.toFixed(2)),
      time_in_force: 'gtc',
      client_order_id: orderTag(symbol),
    }),
  })
}

// Alpaca tracks the high-water mark itself, so the trail keeps working
// between bot runs.
export function placeTrailingStop(symbol, qty, trailPrice) {
  return alpacaFetch(BASE_URL, '/v2/orders', {
    method: 'POST',
    body: JSON.stringify({
      symbol,
      qty: String(qty),
      side: 'sell',
      type: 'trailing_stop',
      trail_price: String(Number(trailPrice.toFixed(2))),
      time_in_force: 'gtc',
      client_order_id: orderTag(symbol),
    }),
  })
}

export function sellMarket(symbol, qty) {
  return alpacaFetch(BASE_URL, '/v2/orders', {
    method: 'POST',
    body: JSON.stringify({
      symbol,
      qty: String(qty),
      side: 'sell',
      type: 'market',
      time_in_force: 'day',
      client_order_id: orderTag(symbol),
    }),
  })
}
