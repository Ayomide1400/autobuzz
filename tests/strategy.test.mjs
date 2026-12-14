import assert from 'node:assert/strict'
const ROOT = new URL("..", import.meta.url).href.replace(/\/$/, "")
const S = await import(ROOT + '/api/_lib/strategy.js')
const { DEFAULTS: C } = await import(ROOT + '/api/_lib/strategyConfig.js')
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name) }

t('symbol filter', () => { assert.ok(S.isTradableSymbol('NVDA')); assert.ok(S.isTradableSymbol('BRK.B')); assert.ok(!S.isTradableSymbol('BTC.X')); assert.ok(!S.isTradableSymbol('401JK.X')) })
t('excludes leveraged/vol', () => {
  assert.ok(S.isExcludedInstrument('UVXY', '')); assert.ok(S.isExcludedInstrument('XYZ', 'Direxion Daily Semiconductor Bull 3X Shares'))
  assert.ok(S.isExcludedInstrument('ABC', 'ProShares UltraShort QQQ')); assert.equal(S.isExcludedInstrument('NVDA', 'NVIDIA Corporation Common Stock'), null)
})
t('session math (ET offset in clock)', () => {
  const s = S.sessionInfo('2026-12-14T10:00:00.000-05:00', { open: '09:30', close: '16:00' })
  assert.equal(s.minutesSinceOpen, 30); assert.equal(s.minutesToClose, 360); assert.equal(s.todayEt, '2026-12-14')
  assert.match(S.entryWindowOpen(S.sessionInfo('2026-12-14T09:40:00-05:00', null), C), /too early/)
  assert.match(S.entryWindowOpen(S.sessionInfo('2026-12-14T15:45:00-05:00', null), C), /too late/)
  assert.match(S.entryWindowOpen(S.sessionInfo('2026-11-27T12:45:00-05:00', { open: '09:30', close: '13:00' }), C), /too late/) // half day
  assert.equal(S.entryWindowOpen(s, C), null)
})
t('quick screen', () => {
  assert.match(S.quickScreen({ price: 4, changePct: .05, vwap: 3.9 }, C), /under \$5/)
  assert.match(S.quickScreen({ price: 10, changePct: .01, vwap: 9 }, C), /up only/)
  assert.match(S.quickScreen({ price: 10, changePct: .25, vwap: 9 }, C), /too late to chase/)
  assert.match(S.quickScreen({ price: 10, changePct: .05, vwap: 10.5 }, C), /below today's average/)
  assert.equal(S.quickScreen({ price: 10, changePct: .05, vwap: 9.8 }, C), null)
})
const bars = Array.from({ length: 30 }, (_, i) => ({ t: `2026-11-${String(i + 1).padStart(2, '0')}T05:00:00Z`, o: 10, h: 10.5, l: 9.5, c: 10, v: 100000 }))
t('ATR', () => assert.equal(S.atr(bars), 1))
t('history screen: rel volume + liquidity', () => {
  const sess = { elapsedFraction: 0.5 }
  assert.match(S.historyScreen({ volume: 60000 }, bars, sess, C).reject, /1.2x normal/)
  const ok = S.historyScreen({ volume: 150000 }, bars, sess, C); assert.equal(ok.relVolume, 3); assert.equal(ok.atr, 1)
  const thin = bars.map(b => ({ ...b, v: 1000 })); assert.match(S.historyScreen({ volume: 5000 }, thin, sess, C).reject, /thinly/)
})
t('stop distance clamped', () => {
  assert.equal(S.stopDistance(100, 2, C), 3)       // 1.5*2=3 → 3%
  assert.equal(S.stopDistance(100, 1, C), 3)       // 1.5 < 3% floor → 3
  assert.equal(S.stopDistance(100, 20, C), 12)     // 30 > 12% cap → 12
})
t('risk sizing', () => {
  // $100k, 0.5% risk = $500, $3 risk/share → 166 sh, but cap 10% = $10k /$100 = 100 sh
  assert.equal(S.positionSize({ equity: 100000, buyingPower: 100000, price: 100, riskPerShare: 3 }, C), 100)
  assert.equal(S.positionSize({ equity: 100000, buyingPower: 100000, price: 20, riskPerShare: 1.5 }, C), 333)
  assert.equal(S.positionSize({ equity: 100000, buyingPower: 1000, price: 20, riskPerShare: 1.5 }, C), 47)
})
t('regime', () => {
  const up = bars.map((b, i) => ({ ...b, c: 500 + i })); const vix = bars.map(b => ({ ...b, c: 30 }))
  assert.ok(S.regimeCheck({ spyPrice: 530, spyBars: up, spyChangePct: .002, vixyPrice: 31, vixyBars: vix }, C).ok)
  const r = S.regimeCheck({ spyPrice: 500, spyBars: up, spyChangePct: -.02, vixyPrice: 40, vixyBars: vix }, C)
  assert.equal(r.reasons.length, 3)
})
t('daily loss', () => {
  assert.ok(S.dailyLossCheck({ equity: 99000, last_equity: 100000 }, C).ok)
  assert.ok(!S.dailyLossCheck({ equity: 98400, last_equity: 100000 }, C).ok)
})
t('weekdays', () => { assert.equal(S.weekdaysBetween('2026-12-11T15:00:00Z', '2026-12-14T15:00:00Z'), 1); assert.equal(S.weekdaysBetween('2026-12-09T15:00:00Z', '2026-12-14T15:00:00Z'), 3) })
t('manage position', () => {
  const plan = { entryPrice: 100, riskPerShare: 3, timestamp: '2026-12-14T15:00:00Z' }
  const now = '2026-12-14T18:00:00Z'
  assert.equal(S.managePosition({ plan, qty: 10, price: 103, vwap: 101, trending: true, partialTaken: false, nowIso: now }, C).action, 'partial')
  assert.equal(S.managePosition({ plan, qty: 10, price: 103, vwap: 101, trending: true, partialTaken: false, nowIso: now }, C).sellQty, 5)
  assert.equal(S.managePosition({ plan, qty: 10, price: 101, vwap: 102, trending: false, partialTaken: false, nowIso: now }, C).action, 'close')
  assert.equal(S.managePosition({ plan, qty: 10, price: 101, vwap: 100, trending: false, partialTaken: false, nowIso: now }, C).action, 'hold')
  assert.equal(S.managePosition({ plan, qty: 10, price: 101, vwap: 100, trending: true, partialTaken: false, nowIso: '2026-12-17T18:00:00Z' }, C).action, 'close')
  assert.equal(S.managePosition({ plan, qty: 5, price: 101, vwap: 102, trending: false, partialTaken: true, nowIso: '2026-12-17T18:00:00Z' }, C).action, 'hold')
})
console.log(`\n${n} groups passed`)
