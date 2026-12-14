import {
  getAccount,
  getMarketClock,
  getTradingDay,
  getPositions,
  getOrders,
  getOpenOrders,
  getBotOwnedSymbols,
  getSnapshots,
  snapshotStats,
  getBars,
  getAsset,
  closePosition,
  cancelOpenOrdersAndWait,
  placeEntryWithStop,
  placeStop,
  placeTrailingStop,
  sellMarket,
  waitForFill,
} from '../_lib/alpaca.js'
import { isAutoTradingEnabled } from '../_lib/tradingStatus.js'
import { getStrategyConfig } from '../_lib/strategyConfig.js'
import { getTradeLog, appendTradeEvents, getOpenBuys, partialQtySold } from '../_lib/tradeLog.js'
import { appendEquitySnapshot } from '../_lib/equityHistory.js'
import { getSector, hasEarningsBetween } from '../_lib/finnhub.js'
import { notify } from '../_lib/notify.js'
import { isAdmin } from '../_lib/adminAuth.js'
import { recordHeartbeat } from '../_lib/heartbeat.js'
import {
  STRATEGY_VERSION,
  isTradableSymbol,
  isExcludedInstrument,
  completedBars,
  sessionInfo,
  entryWindowOpen,
  regimeCheck,
  dailyLossCheck,
  quickScreen,
  historyScreen,
  stopDistance,
  positionSize,
  managePosition,
} from '../_lib/strategy.js'

// CRON_SECRET: GitHub Actions backup. SCHEDULER_SECRET: the external
// scheduler (cron-job.org), kept separate so either can be revoked alone.
function hasCronSecret(req) {
  return [process.env.CRON_SECRET, process.env.SCHEDULER_SECRET].some(
    (secret) => Boolean(secret) && req.headers.authorization === `Bearer ${secret}`,
  )
}

function eventId(kind, symbol) {
  return `${kind}-${Date.now()}-${symbol}-${Math.floor(Math.random() * 1e6)}`
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

const fmtPct = (v) => `${(v * 100).toFixed(1)}%`

// Positions that closed on their own since the last run (stop or trailing
// stop filled at Alpaca). Log the real fill for whatever shares remained.
async function syncClosedPositions(heldSymbols, openBuys, events) {
  const newEvents = []
  for (const [symbol, buy] of Object.entries(openBuys)) {
    if (heldSymbols.has(symbol)) continue
    const recentOrders = await getOrders({ status: 'closed', limit: 10, symbols: [symbol] })
    const sellFill = recentOrders.find(
      (o) => o.side === 'sell' && o.status === 'filled' && new Date(o.filled_at) > new Date(buy.timestamp),
    )
    if (!sellFill) continue // Not settled yet; pick it up next run.

    const exitPrice = Number(sellFill.filled_avg_price)
    const qty = Number(buy.qty) - partialQtySold(events, buy.id)
    const realizedPl = Number(((exitPrice - buy.price) * qty).toFixed(2))
    const reason =
      sellFill.type === 'trailing_stop'
        ? 'Trailing stop hit (locked in gains)'
        : sellFill.type === 'stop'
          ? 'Stop-loss hit'
          : sellFill.type === 'limit'
            ? 'Take-profit target hit'
            : 'Position closed'

    newEvents.push({
      id: eventId('sell', symbol),
      kind: 'sell',
      strategy: buy.strategy || 'v1',
      symbol,
      qty,
      price: exitPrice,
      realizedPl,
      reason,
      timestamp: sellFill.filled_at,
      orderId: sellFill.id,
      matchedBuyId: buy.id,
    })
    await notify(`${realizedPl >= 0 ? '✅' : '🛑'} Sold ${symbol}`, `${reason}: ${realizedPl >= 0 ? '+' : ''}$${realizedPl.toFixed(2)}`)
  }
  return newEvents
}

// The plan for a held position: from its v2 buy record, or reconstructed
// for anything older (v1 buys had no stop/risk recorded).
function planFor(position, buy, config) {
  const entryPrice = Number(buy?.price ?? position.avg_entry_price)
  const riskPerShare = Number(buy?.riskPerShare) || entryPrice * 0.05
  return {
    buy,
    entryPrice,
    riskPerShare,
    stopPrice: Number(buy?.stopPrice) || entryPrice - riskPerShare,
    timestamp: buy?.timestamp || '2000-01-01T00:00:00Z',
    sector: buy?.sector || null,
    strategy: buy?.strategy || 'v1',
    legacy: !buy?.riskPerShare,
    config,
  }
}

async function fillPrice(order, fallback) {
  try {
    const filled = await waitForFill(order.id)
    const px = Number(filled?.filled_avg_price)
    if (filled?.status === 'filled' && px) return { price: px, estimated: false }
  } catch {
    // fall through to the estimate
  }
  return { price: Number(fallback), estimated: true }
}

export default async function handler(req, res) {
  // Read from the raw URL: req.query isn't populated in every runtime.
  const dryRunParam = req.query?.dryRun ?? new URL(req.url || '/', 'http://localhost').searchParams.get('dryRun')
  const dryRun = dryRunParam === '1' || dryRunParam === 'true'
  const authorized = dryRun ? hasCronSecret(req) || isAdmin(req) : hasCronSecret(req)
  if (!authorized) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }

  const actions = []
  const decisions = []
  const errors = []
  const bought = []
  const sold = []

  // Record what this run did for the dashboard's bot-status panel. Never
  // let a heartbeat failure break a trading run.
  const trigger = /curl/i.test(req.headers['user-agent'] || '') ? 'github-actions' : 'scheduler'
  const beat = async (entry) => {
    if (dryRun) return
    try {
      await recordHeartbeat({ at: new Date().toISOString(), trigger, ...entry })
    } catch (err) {
      errors.push(`heartbeat: ${err.message}`)
    }
  }

  try {
    const account = await getAccount()
    if (!dryRun) {
      try {
        await appendEquitySnapshot(account.equity)
      } catch (err) {
        errors.push(`equity snapshot: ${err.message}`)
      }
    }

    // Never trade while the market is closed: orders would queue and fill at
    // the next open at prices nobody saw. (Dry runs still evaluate, for testing.)
    const clock = await getMarketClock()
    if (!clock.is_open && !dryRun) {
      await beat({ result: 'market closed', nextOpen: clock.next_open })
      res.status(200).json({ skipped: true, reason: 'market closed', nextOpen: clock.next_open })
      return
    }
    if (!dryRun && !(await isAutoTradingEnabled())) {
      await beat({ result: 'paused' })
      res.status(200).json({ skipped: true, reason: 'paused' })
      return
    }

    const config = await getStrategyConfig()
    const tradingDay = await getTradingDay(clock.timestamp.slice(0, 10)).catch(() => null)
    const session = sessionInfo(clock.timestamp, tradingDay)
    const nowIso = new Date().toISOString()

    const trendingRes = await fetch('https://api.stocktwits.com/api/2/trending/symbols.json')
    if (!trendingRes.ok) throw new Error(`Stocktwits fetch failed: ${trendingRes.status}`)
    const trendingList = ((await trendingRes.json()).symbols || []).map((s) => s.symbol)
    const trending = new Set(trendingList)

    const [positions, taggedSymbols, events] = await Promise.all([
      getPositions(),
      getBotOwnedSymbols(),
      getTradeLog(),
    ])
    const openBuys = getOpenBuys(events)
    const heldSymbols = new Set(positions.map((p) => p.symbol))
    // A position is the bot's if its buy was tagged OR the log has it open
    // (the tagged-order lookup only sees the last 200 orders).
    const isBot = (symbol) => taggedSymbols.has(symbol) || Boolean(openBuys[symbol])

    const reconciled = await syncClosedPositions(heldSymbols, openBuys, events)
    for (const e of reconciled) actions.push({ symbol: e.symbol, action: 'closed', reason: e.reason, realizedPl: e.realizedPl })
    if (reconciled.length && !dryRun) await appendTradeEvents(reconciled)

    const candidates = trendingList.filter((s) => isTradableSymbol(s) && !heldSymbols.has(s))
    const botPositions = positions.filter((p) => isBot(p.symbol))
    const snapshotSymbols = [...new Set([...candidates, ...botPositions.map((p) => p.symbol), 'SPY', 'VIXY'])]
    const snapshots = await getSnapshots(snapshotSymbols)
    const statsOf = (s) => snapshotStats(snapshots[s])

    // ---- Manage open positions -------------------------------------------
    const exitEvents = []
    const sectorCounts = {}
    let openCount = 0

    for (const position of botPositions) {
      const symbol = position.symbol
      const buy = openBuys[symbol]
      const plan = planFor(position, buy, config)
      const qty = Number(position.qty)
      const price = Number(position.current_price)
      const partialTaken = buy ? partialQtySold(events, buy.id) > 0 : false

      let decision
      if (!Number.isInteger(qty)) {
        decision = { action: 'close', reason: 'Old fractional v1 position: closing to start the new rules clean' }
      } else if (price <= plan.stopPrice && !partialTaken) {
        decision = { action: 'close', reason: 'Price already below the stop' }
      } else {
        decision = managePosition(
          { plan, qty, price, vwap: statsOf(symbol)?.vwap, trending: trending.has(symbol), partialTaken, nowIso },
          config,
        )
      }

      try {
        if (decision.action === 'partial') {
          actions.push({ symbol, action: 'sell half', qty: decision.sellQty, reason: decision.reason })
          if (!dryRun) {
            await cancelOpenOrdersAndWait(symbol)
            const order = await sellMarket(symbol, decision.sellQty)
            const fill = await fillPrice(order, price)
            const remaining = qty - decision.sellQty
            await placeTrailingStop(symbol, remaining, plan.riskPerShare)
            exitEvents.push({
              id: eventId('sell', symbol),
              kind: 'sell',
              partial: true,
              strategy: plan.strategy,
              symbol,
              qty: decision.sellQty,
              price: fill.price,
              priceEstimated: fill.estimated || undefined,
              realizedPl: Number(((fill.price - plan.entryPrice) * decision.sellQty).toFixed(2)),
              reason: decision.reason,
              timestamp: new Date().toISOString(),
              orderId: order.id,
              matchedBuyId: buy?.id,
            })
            await notify(`💰 Took profit on half of ${symbol}`, decision.reason)
          }
          openCount++
          if (plan.sector) sectorCounts[plan.sector] = (sectorCounts[plan.sector] || 0) + 1
        } else if (decision.action === 'close') {
          actions.push({ symbol, action: 'sell all', qty, reason: decision.reason })
          if (!dryRun) {
            await cancelOpenOrdersAndWait(symbol)
            const order = await closePosition(symbol)
            const fill = await fillPrice(order, price)
            const realizedPl = Number(((fill.price - plan.entryPrice) * qty).toFixed(2))
            exitEvents.push({
              id: eventId('sell', symbol),
              kind: 'sell',
              strategy: plan.strategy,
              symbol,
              qty,
              price: fill.price,
              priceEstimated: fill.estimated || undefined,
              realizedPl,
              reason: decision.reason,
              timestamp: new Date().toISOString(),
              orderId: order.id,
              matchedBuyId: buy?.id,
            })
            sold.push(symbol)
            await notify(`${realizedPl >= 0 ? '✅' : '🛑'} Sold ${symbol}`, `${decision.reason}: ${realizedPl >= 0 ? '+' : ''}$${realizedPl.toFixed(2)}`)
          }
        } else {
          openCount++
          if (plan.sector) sectorCounts[plan.sector] = (sectorCounts[plan.sector] || 0) + 1
          // Self-heal: every held position must have a resting exit order.
          const open = await getOpenOrders(symbol)
          if (!open.some((o) => o.side === 'sell')) {
            actions.push({ symbol, action: partialTaken ? 'add trailing stop' : 'add stop', reason: 'No exit order was resting' })
            if (!dryRun) {
              if (partialTaken) await placeTrailingStop(symbol, qty, plan.riskPerShare)
              else await placeStop(symbol, qty, plan.stopPrice)
            }
          }
        }
      } catch (err) {
        errors.push(`${decision.action} ${symbol}: ${err.message}`)
      }
    }
    // Persist exits before buying: a real sell already happened.
    if (exitEvents.length) await appendTradeEvents(exitEvents)

    // ---- Market-wide gates -------------------------------------------------
    const gates = []
    if (!clock.is_open) gates.push('market is closed (dry run only)')
    const windowBlock = entryWindowOpen(session, config)
    if (windowBlock) gates.push(windowBlock)
    const loss = dailyLossCheck(account, config)
    if (!loss.ok) gates.push(`daily loss limit hit: ${loss.reason}`)

    const historyStart = addDays(session.todayEt, -60)
    const [spyBarsAll, vixyBarsAll] = await Promise.all([
      getBars('SPY', { start: historyStart, limit: 100 }).catch(() => []),
      getBars('VIXY', { start: historyStart, limit: 100 }).catch(() => []),
    ])
    const regime = regimeCheck(
      {
        spyPrice: statsOf('SPY')?.price,
        spyChangePct: statsOf('SPY')?.changePct ?? null,
        spyBars: completedBars(spyBarsAll, session.todayEt),
        vixyPrice: statsOf('VIXY')?.price,
        vixyBars: completedBars(vixyBarsAll, session.todayEt),
      },
      config,
    )
    if (!regime.ok) gates.push(...regime.reasons.map((r) => `market check: ${r}`))

    let slots = config.maxOpenPositions - openCount
    if (slots <= 0) gates.push(`all ${config.maxOpenPositions} position slots are full`)

    // ---- Screen candidates -------------------------------------------------
    const boughtToday = new Set(
      events.filter((e) => e.kind === 'buy' && e.timestamp.slice(0, 10) === session.todayEt).map((e) => e.symbol),
    )
    const quickPass = []
    for (const symbol of candidates) {
      if (boughtToday.has(symbol)) {
        decisions.push({ symbol, verdict: 'skip', reason: 'already traded today' })
        continue
      }
      const reject = quickScreen(statsOf(symbol), config)
      if (reject) decisions.push({ symbol, verdict: 'skip', reason: reject })
      else quickPass.push(symbol)
    }

    const screened = await Promise.all(
      quickPass.map(async (symbol) => {
        try {
          const bars = completedBars(await getBars(symbol, { start: historyStart, limit: 100 }), session.todayEt)
          return { symbol, stats: statsOf(symbol), ...historyScreen(statsOf(symbol), bars, session, config) }
        } catch (err) {
          return { symbol, reject: `price history unavailable (${err.message.slice(0, 60)})` }
        }
      }),
    )
    const qualified = []
    for (const s of screened) {
      if (s.reject) decisions.push({ symbol: s.symbol, verdict: 'skip', reason: s.reject })
      else qualified.push(s)
    }
    // Unusual volume is the strongest confirmation that buzz is real money.
    qualified.sort((a, b) => b.relVolume - a.relVolume)

    let cash = Number(account.cash)
    const equity = Number(account.equity)
    const buyEvents = []

    for (const c of qualified) {
      const { symbol, stats } = c
      if (slots <= 0) {
        decisions.push({ symbol, verdict: 'skip', reason: 'qualified, but no free position slot' })
        continue
      }
      try {
        const asset = await getAsset(symbol)
        if (!asset.tradable) {
          decisions.push({ symbol, verdict: 'skip', reason: 'not tradable on Alpaca' })
          continue
        }
        const excluded = isExcludedInstrument(symbol, asset.name)
        if (excluded) {
          decisions.push({ symbol, verdict: 'skip', reason: excluded })
          continue
        }
        if (config.earningsBlackoutDays > 0) {
          const soon = await hasEarningsBetween(symbol, session.todayEt, addDays(session.todayEt, config.earningsBlackoutDays)).catch(() => false)
          if (soon) {
            decisions.push({ symbol, verdict: 'skip', reason: `reports earnings within ${config.earningsBlackoutDays} days` })
            continue
          }
        }
        const sector = await getSector(symbol).catch(() => null)
        if (sector && (sectorCounts[sector] || 0) >= config.maxPerSector) {
          decisions.push({ symbol, verdict: 'skip', reason: `already ${config.maxPerSector} positions in ${sector}` })
          continue
        }

        const riskPerShare = stopDistance(stats.price, c.atr, config)
        const stopPrice = stats.price - riskPerShare
        const qty = positionSize({ equity, buyingPower: cash, price: stats.price, riskPerShare }, config)
        if (qty < 1) {
          decisions.push({ symbol, verdict: 'skip', reason: 'position size rounds to 0 shares' })
          continue
        }
        const why = `Trending, up ${fmtPct(stats.changePct)} today, volume ${c.relVolume.toFixed(1)}x normal, above VWAP`
        const plan = `${qty} sh ≈ $${Math.round(qty * stats.price).toLocaleString()}, stop $${stopPrice.toFixed(2)} (risk ≈ $${Math.round(qty * riskPerShare)})`

        if (gates.length) {
          decisions.push({ symbol, verdict: 'blocked', reason: `${why}. Would buy ${plan}, but: ${gates.join('; ')}` })
          continue
        }
        if (dryRun) {
          decisions.push({ symbol, verdict: 'would buy', reason: `${why}. ${plan}` })
          slots--
          cash -= qty * stats.price
          if (sector) sectorCounts[sector] = (sectorCounts[sector] || 0) + 1
          continue
        }

        const order = await placeEntryWithStop(symbol, qty, stopPrice)
        const fill = await fillPrice(order, stats.price)
        bought.push(symbol)
        slots--
        cash -= qty * fill.price
        if (sector) sectorCounts[sector] = (sectorCounts[sector] || 0) + 1
        decisions.push({ symbol, verdict: 'bought', reason: `${why}. ${plan}` })
        buyEvents.push({
          id: eventId('buy', symbol),
          kind: 'buy',
          strategy: STRATEGY_VERSION,
          symbol,
          qty,
          price: fill.price,
          priceEstimated: fill.estimated || undefined,
          notional: Number((qty * fill.price).toFixed(2)),
          stopPrice: Number(stopPrice.toFixed(2)),
          riskPerShare: Number(Math.max(fill.price - stopPrice, riskPerShare * 0.5).toFixed(4)),
          atr: Number(c.atr.toFixed(4)),
          relVolume: Number(c.relVolume.toFixed(2)),
          sector,
          reason: why,
          timestamp: new Date().toISOString(),
          orderId: order.id,
        })
        await notify(`📈 Bought ${symbol}`, `${plan}`)
      } catch (err) {
        errors.push(`buy ${symbol}: ${err.message}`)
      }
    }
    if (buyEvents.length) await appendTradeEvents(buyEvents)

    // Keep the stored copy small: interesting decisions first.
    const rank = { bought: 0, 'would buy': 1, blocked: 2, skip: 3 }
    const topDecisions = decisions.slice().sort((a, b) => rank[a.verdict] - rank[b.verdict]).slice(0, 15)
    await beat({
      result: 'ran',
      gates,
      openPositions: openCount,
      slotsLeft: Math.max(slots, 0),
      evaluated: decisions.length,
      qualified: decisions.filter((d) => d.verdict !== 'skip').length,
      actions,
      decisions: topDecisions,
      bought,
      sold,
      errors: errors.slice(0, 5),
    })

    res.status(200).json({
      dryRun,
      strategy: STRATEGY_VERSION,
      marketOpen: clock.is_open,
      session,
      openPositions: openCount,
      slotsLeft: Math.max(slots, 0),
      gates,
      actions,
      decisions,
      bought,
      sold,
      errors,
    })
  } catch (err) {
    res.status(500).json({ error: err.message, actions, decisions, bought, sold, errors })
  }
}
