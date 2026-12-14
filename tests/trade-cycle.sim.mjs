import assert from 'node:assert/strict'
const ROOT = new URL("..", import.meta.url).href.replace(/\/$/, "")
process.env.CRON_SECRET = 'cs'; process.env.ADMIN_KEY = 'ak'; process.env.GITHUB_REPO = 'x/y'; process.env.FINNHUB_API_KEY = 'f'
const NOW = '2026-12-14T11:00:00.000-05:00'
const day = (i) => `2026-11-${String(i + 1).padStart(2, '0')}T05:00:00Z`
const mkBars = (c, v, rng = 1) => Array.from({ length: 30 }, (_, i) => ({ t: day(i), o: c, h: c + rng / 2, l: c - rng / 2, c, v }))
const store = {
  'state/trade-log.json': { events: [
    { id: 'b-AAA', kind: 'buy', strategy: 'v2', symbol: 'AAA', qty: 10, price: 100, riskPerShare: 3, stopPrice: 97, timestamp: '2026-12-14T15:00:00Z' },
    { id: 'b-CCC', kind: 'buy', strategy: 'v2', symbol: 'CCC', qty: 20, price: 50, riskPerShare: 2, stopPrice: 48, sector: 'Tech', timestamp: '2026-12-14T15:10:00Z' },
    { id: 'b-DDD', kind: 'buy', strategy: 'v2', symbol: 'DDD', qty: 10, price: 20, riskPerShare: 1, stopPrice: 19, timestamp: '2026-12-11T15:00:00Z' },
    { id: 's-DDD-p', kind: 'sell', partial: true, strategy: 'v2', symbol: 'DDD', qty: 5, price: 21, realizedPl: 5, matchedBuyId: 'b-DDD', timestamp: '2026-12-12T15:00:00Z' },
  ] },
  'state/trading-status.json': { enabled: true },
  'state/equity-history.json': { snapshots: [] },
}
const orders = []; const cancels = []
const snap = (p, prev, v, vw) => ({ latestTrade: { p }, dailyBar: { o: prev, c: p, v, vw }, prevDailyBar: { c: prev } })
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
globalThis.fetch = async (url, opt = {}) => {
  const u = new URL(url); const p = u.pathname; const m = opt.method || 'GET'
  if (u.host === 'api.github.com') {
    const path = p.split('/contents/')[1]
    if (m === 'PUT') { store[path] = JSON.parse(Buffer.from(JSON.parse(opt.body).content, 'base64').toString()); return json({}) }
    if (!store[path]) return json({}, 404)
    return (opt.headers?.Accept || '').includes('raw') ? new Response(JSON.stringify(store[path])) : json({ sha: 'abc' })
  }
  if (u.host === 'api.stocktwits.com') return json({ symbols: ['NEWA', 'NEWB', 'BTC.X', 'NEWC', 'AAA'].map((symbol) => ({ symbol })) })
  if (u.host === 'finnhub.io') {
    if (p.includes('profile2')) return json({ finnhubIndustry: 'Tech' })
    return json({ earningsCalendar: [] })
  }
  if (u.host === 'data.alpaca.markets') {
    if (p.includes('snapshots')) {
      assert.equal(u.searchParams.get('feed'), 'iex')
      return json({ snapshots: {
        NEWA: snap(30, 28.5, 120000, 29.5), NEWB: snap(30, 28.5, 120000, 29.5), NEWC: snap(30, 29.8, 999999, 29),
        AAA: snap(104, 100, 1, 103), CCC: snap(50.5, 50, 1, 50), BBB: snap(10, 10, 1, 10),
        SPY: snap(600, 599, 1, 599), VIXY: snap(30, 30, 1, 30),
      } })
    }
    const sym = u.searchParams.get('symbols')
    const bars = { SPY: mkBars(590, 1e6), VIXY: mkBars(30, 1e5), NEWA: mkBars(28, 100000, 1.6), NEWB: mkBars(28, 100000, 1.6) }[sym] || []
    return json({ bars: { [sym]: bars } })
  }
  // trading API
  if (p === '/v2/account') return json({ equity: '100000', last_equity: '100000', cash: '90000', buying_power: '180000' })
  if (p === '/v2/clock') return json({ timestamp: NOW, is_open: true, next_close: '2026-12-14T16:00:00-05:00' })
  if (p === '/v2/calendar') return json([{ date: '2026-12-14', open: '09:30', close: '16:00' }])
  if (p === '/v2/positions' && m === 'GET') return json([
    { symbol: 'AAA', qty: '10', avg_entry_price: '100', current_price: '104' },
    { symbol: 'BBB', qty: '3.2', avg_entry_price: '11', current_price: '10' },
    { symbol: 'CCC', qty: '20', avg_entry_price: '50', current_price: '50.5' },
  ])
  if (p.startsWith('/v2/positions/') && m === 'DELETE') { const id = 'close-' + p.split('/').pop(); orders.push({ id, kind: 'close', symbol: p.split('/').pop() }); return json({ id }) }
  if (p.startsWith('/v2/assets/')) { const s = p.split('/').pop(); return json({ tradable: true, name: s === 'NEWB' ? 'Direxion Daily NEWA Bull 2X Shares' : `${s} Inc Common Stock` }) }
  if (p === '/v2/orders' && m === 'POST') { const b = JSON.parse(opt.body); const id = `o${orders.length}`; orders.push({ id, ...b }); return json({ id, ...b }) }
  if (p === '/v2/orders' && m === 'GET') {
    const st = u.searchParams.get('status'); const syms = u.searchParams.get('symbols')
    if (st === 'open') return json(syms === 'AAA' && !cancels.includes('AAA') ? [{ id: 'leg', side: 'sell' }] : [])
    if (st === 'closed' && syms === 'DDD') return json([{ id: 'f1', side: 'sell', status: 'filled', type: 'trailing_stop', filled_at: '2026-12-13T15:00:00Z', filled_avg_price: '23' }])
    if (st === 'closed' && !syms) return json([{ client_order_id: 'buzz-1-BBB', side: 'buy', status: 'filled', symbol: 'BBB' }])
    return json([])
  }
  if (p.startsWith('/v2/orders/') && m === 'DELETE') { cancels.push('AAA'); return new Response(null, { status: 204 }) }
  if (p.startsWith('/v2/orders/')) { const id = p.split('/').pop(); const px = { o0: '104.1', 'close-BBB': '9.9', o4: '30.05' }[id] || '30'; return json({ id, status: 'filled', filled_avg_price: px }) }
  throw new Error('unmocked ' + m + ' ' + url)
}
const { default: handler } = await import(ROOT + '/api/cron/trade-cycle.js')
const run = async (headers, query = {}) => { let out; const res = { status(c) { out = { c }; return res }, json(b) { out.b = b; return res } }; await handler({ headers, url: '/api/cron/trade-cycle' + (query.dryRun ? '?dryRun=' + query.dryRun : '') }, res); return out }

assert.equal((await run({})).c, 401)
assert.equal((await run({ 'x-admin-key': 'ak' })).c, 401, 'admin key alone must not run a LIVE cycle')

const r = await run({ authorization: 'Bearer cs' })
if (r.c !== 200) console.log(r.b)
console.log('gates:', r.b.gates); console.log('actions:', r.b.actions); console.log('decisions:', r.b.decisions); console.log('errors:', r.b.errors)
console.log('orders:', orders.map(o => [o.kind || o.type, o.symbol, o.side, o.qty, o.order_class, o.time_in_force, o.stop_price ?? o.trail_price ?? o.stop_loss?.stop_price].join(' ')))
const ev = store['state/trade-log.json'].events.slice(4)
console.log('new log events:', ev.map(e => `${e.kind}${e.partial ? '(partial)' : ''} ${e.symbol} qty=${e.qty} px=${e.price} pl=${e.realizedPl ?? ''} ${e.strategy}`))

assert.deepEqual(r.b.errors, [])
const ddd = ev.find(e => e.symbol === 'DDD'); assert.equal(ddd.qty, 5); assert.equal(ddd.realizedPl, 15); assert.match(ddd.reason, /Trailing/)
const aaa = ev.find(e => e.symbol === 'AAA'); assert.ok(aaa.partial); assert.equal(aaa.qty, 5); assert.equal(aaa.realizedPl, 20.5)
assert.ok(orders.some(o => o.type === 'trailing_stop' && o.symbol === 'AAA' && o.qty === '5' && o.trail_price === '3'))
assert.ok(ev.find(e => e.symbol === 'BBB' && e.kind === 'sell'))
assert.ok(orders.some(o => o.type === 'stop' && o.symbol === 'CCC' && o.qty === '20' && o.stop_price === 48 && o.time_in_force === 'gtc'))
const buy = ev.find(e => e.kind === 'buy'); assert.equal(buy.symbol, 'NEWA'); assert.equal(buy.strategy, 'v2'); assert.equal(buy.price, 30.05)
assert.ok(r.b.decisions.some(d => d.symbol === 'NEWB' && /leveraged/.test(d.reason)))
assert.ok(r.b.decisions.some(d => d.symbol === 'NEWC' && /up only/.test(d.reason)))
assert.ok(!r.b.decisions.some(d => d.symbol === 'BTC.X'))
const hb = store['state/heartbeat.json']; assert.equal(hb.result, 'ran'); assert.equal(hb.bought[0], 'NEWA'); assert.ok(hb.decisions.length <= 15 && hb.decisions[0].verdict === 'bought')
console.log('\nLIVE-cycle simulation: all assertions passed (heartbeat recorded)')

const before = orders.length
const d = await run({ 'x-admin-key': 'ak' }, { dryRun: '1' })
assert.equal(d.c, 200); assert.equal(orders.length, before, 'dry run must not place orders'); console.log('dry run placed no orders; decisions:', d.b.decisions.length)
