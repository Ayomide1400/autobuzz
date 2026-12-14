import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchJson, fmtMoney, fmtPct, fmtSignedMoney, fmtSignedPct } from '../lib/api'
import LineChart from '../components/LineChart'
import BotStatus from '../components/BotStatus'

const POLL_MS = 30000

export default function Dashboard() {
  const [account, setAccount] = useState(null)
  const [positions, setPositions] = useState([])
  const [trending, setTrending] = useState([])
  const [summary, setSummary] = useState(null)
  const [legacy, setLegacy] = useState(null)
  const [benchmark, setBenchmark] = useState(null)
  const [config, setConfig] = useState(null)

  const refresh = useCallback(async () => {
    const [accountData, positionsData, trendingData, tradeLogData, benchmarkData, configData] = await Promise.all([
      fetchJson('/api/account').catch(() => null),
      fetchJson('/api/positions').catch(() => ({ positions: [] })),
      fetchJson('/api/trending').catch(() => ({ symbols: [] })),
      fetchJson('/api/trade-log').catch(() => ({ summary: null })),
      fetchJson('/api/benchmark').catch(() => null),
      fetchJson('/api/config').catch(() => null),
    ])
    setAccount(accountData)
    setPositions(positionsData.positions || [])
    setTrending(trendingData.symbols || [])
    setSummary(tradeLogData.summary)
    setLegacy(tradeLogData.legacySummary || null)
    setBenchmark(benchmarkData)
    setConfig(configData)
  }, [])

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, POLL_MS)
    return () => clearInterval(id)
  }, [refresh])

  const heldSymbols = new Set(positions.map((p) => p.symbol))
  const botPositions = positions.filter((p) => p.isBotOwned)
  const externalPositions = positions.filter((p) => !p.isBotOwned)

  const invested = Number(account?.longMarketValue ?? 0)
  const investedPct = account ? invested / Number(account.equity) : 0
  const todayPl = account ? Number(account.equity) - Number(account.lastEquity) : 0

  const chartLines =
    benchmark?.series?.length > 1
      ? [
          { key: 'strategyPl' },
          { key: 'benchmarkPl' },
        ]
      : null

  return (
    <>
      <BotStatus />

      <div className="stats-row">
        <div className="stat-card">
          <div className="stat-label">Equity</div>
          <div className="stat-value">{account ? fmtMoney(account.equity) : '—'}</div>
          {account?.lastEquity && (
            <div className={`stat-footnote ${todayPl >= 0 ? 'pl-positive' : 'pl-negative'}`}>
              {fmtSignedMoney(todayPl)} today ({fmtSignedPct(todayPl / Number(account.lastEquity))})
            </div>
          )}
        </div>
        <div className="stat-card">
          <div className="stat-label">Invested</div>
          <div className="stat-value">{account ? fmtMoney(invested) : '—'}</div>
          {account && <div className="stat-footnote">{fmtPct(investedPct)} of the account is in stocks</div>}
        </div>
        <div className="stat-card">
          <div className="stat-label">Cash</div>
          <div className="stat-value">{account ? fmtMoney(account.cash) : '—'}</div>
          <div className="stat-footnote">Waiting for a qualifying setup</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Bot Positions</div>
          <div className="stat-value">
            {botPositions.length} / {config?.maxOpenPositions ?? '—'}
          </div>
          {externalPositions.length > 0 && (
            <div className="stat-footnote">+{externalPositions.length} not managed by this bot</div>
          )}
        </div>
      </div>

      <div className="strategy-card">
        <div className="strategy-card-title">Strategy: Buzz Momentum v2</div>
        {config && (
          <dl className="strategy-rules">
            <div>
              <dt>Candidates</dt>
              <dd>
                Stocks on Stocktwits' trending list. Buzz only puts a stock on the shortlist; it has to pass every
                check below before the bot buys.
              </dd>
            </div>
            <div>
              <dt>Entry</dt>
              <dd>
                Up {fmtPct(config.minDayChangePct)} to {fmtPct(config.maxDayChangePct)} today, trading above
                today's average price (VWAP), on at least {config.minRelVolume}x its normal volume, priced $
                {config.minPrice}+. No leveraged or volatility funds, nothing reporting earnings within{' '}
                {config.earningsBlackoutDays} days, and no buys in the first {config.skipFirstMinutes} or last{' '}
                {config.skipLastMinutes} minutes.
              </dd>
            </div>
            <div>
              <dt>Sizing</dt>
              <dd>
                Sized so a stop-out loses about {fmtPct(config.riskPerTradePct)} of the account
                {account ? ` (≈${fmtMoney(Number(account.equity) * config.riskPerTradePct)})` : ''}, never more than{' '}
                {fmtPct(config.maxPositionPct)} in one stock. Up to {config.maxOpenPositions} positions, at most{' '}
                {config.maxPerSector} per sector.
              </dd>
            </div>
            <div>
              <dt>Exit</dt>
              <dd>
                Stop-loss set from the stock's normal daily range ({config.atrStopMultiple}x, between{' '}
                {fmtPct(config.minStopPct)} and {fmtPct(config.maxStopPct)}). At +{config.partialAtR}R it sells half
                and trails a stop behind the rest. Exits early if it goes nowhere for {config.maxHoldDays} days, or
                drops off trending and falls below VWAP.
              </dd>
            </div>
            <div>
              <dt>Market safety</dt>
              <dd>
                No new buys when the S&amp;P 500 is below its {config.regimeSmaDays}-day average or down{' '}
                {fmtPct(config.regimeMaxSpyDrop)}+ on the day, when fear (VIXY) spikes, or after the account loses{' '}
                {fmtPct(config.dailyLossLimitPct)} in a day. Only trades while the market is open.
              </dd>
            </div>
          </dl>
        )}
        <p className="strategy-tune">
          <Link to="/settings">Every number here is adjustable in Settings</Link> — nothing is hardcoded.
          Want to act yourself instead of waiting on the strategy? Open any stock's page (via search or the
          lists below) for a manual buy/sell that bypasses this entirely.
        </p>
      </div>

      <details className="risk-panel">
        <summary>Before you'd trust this with real money — read this</summary>
        <ul>
          <li>
            <strong>This trades without anyone watching.</strong> Every position has a stop-loss resting at
            the broker (good overnight too), so it's protected even between bot runs.
          </li>
          <li>
            <strong>"Trending" is attention, not quality.</strong> The momentum, volume and market checks rule
            out obviously weak entries, but they don't turn buzz into a proven edge — professional use of sentiment data
            treats it as a confirming signal alongside other conditions, not a standalone reason to buy.
          </li>
          <li>
            <strong>Stop-losses limit damage, they don't prevent it.</strong> A fast-moving or illiquid stock
            can fill below the stop price (slippage).
          </li>
          <li>
            <strong>This is paper money.</strong> The benchmark chart below exists so you can see whether this
            rule actually beats just buying an index fund — not to claim that it already does.
          </li>
        </ul>
      </details>

      <div className="grid">
        <div className="panel">
          <div className="panel-title">
            <h2>Trending now</h2>
            <span className="count">{trending.length}</span>
          </div>
          {trending.length === 0 ? (
            <div className="empty-state">No trending data yet</div>
          ) : (
            <div className="buzz-list">
              {trending.map((s) => (
                <Link className="buzz-row" key={s.symbol} to={`/stock/${s.symbol}`}>
                  <div>
                    <div className="buzz-symbol">{s.symbol}</div>
                    {s.title && <div className="buzz-title">{s.title}</div>}
                  </div>
                  <div className="buzz-right">
                    {s.changePct !== null && (
                      <span className={Number(s.changePct) >= 0 ? 'pl-positive' : 'pl-negative'}>
                        {fmtSignedPct(s.changePct)}
                      </span>
                    )}
                    <span className="confidence-badge" title="Momentum + liquidity + buzz, 0-100">
                      {s.confidence}
                    </span>
                    <span className={`pill ${heldSymbols.has(s.symbol) ? 'held' : 'not-held'}`}>
                      {heldSymbols.has(s.symbol) ? 'Held' : 'Not held'}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="panel">
          <div className="panel-title">
            <h2>Open positions</h2>
            <span className="count">{positions.length}</span>
          </div>
          {positions.length === 0 ? (
            <div className="empty-state">No open positions</div>
          ) : (
            <div>
              {positions.map((p) => (
                <Link className="position-row" key={p.symbol} to={`/stock/${p.symbol}`}>
                  <div>
                    <div className="position-symbol">
                      {p.symbol}
                      {!p.isBotOwned && <span className="external-tag">not managed by bot</span>}
                    </div>
                    <div className="position-meta">
                      {p.qty} sh @ {fmtMoney(p.avgEntryPrice)}
                      {p.plan && <> · stop {fmtMoney(p.plan.stopPrice)}</>}
                    </div>
                    {p.plan && <RProgress plan={p.plan} />}
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div className={Number(p.unrealizedPl) >= 0 ? 'pl-positive' : 'pl-negative'}>
                      {fmtMoney(p.unrealizedPl)}
                    </div>
                    <div className="position-meta">{fmtPct(p.unrealizedPlPct)}</div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="panel panel-full">
        <div className="panel-title">
          <h2>Performance vs. just buying the S&amp;P 500</h2>
          <span className="count">
            {summary?.since ? `v2 rules, since ${new Date(summary.since).toLocaleDateString()}` : 'v2 rules: no trades yet'}
          </span>
        </div>
        <div className="performance-body">
          <div className="performance-stats">
            <div className="stat-card">
              <div className="stat-label">Closed trades</div>
              <div className="stat-value">{summary?.closedCount ?? 0}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Win rate</div>
              <div className="stat-value">
                {summary?.winRate === null || summary?.winRate === undefined ? '—' : fmtPct(summary.winRate)}
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Strategy P/L</div>
              <div className={`stat-value ${(summary?.totalRealizedPl ?? 0) >= 0 ? 'pl-positive' : 'pl-negative'}`}>
                {summary ? fmtSignedMoney(summary.totalRealizedPl) : '—'}
              </div>
            </div>
            {benchmark?.series?.length > 1 && (
              <div className="stat-card">
                <div className="stat-label">S&amp;P 500, same $</div>
                <div
                  className={`stat-value ${benchmark.series[benchmark.series.length - 1].benchmarkPl >= 0 ? 'pl-positive' : 'pl-negative'}`}
                >
                  {fmtSignedMoney(benchmark.series[benchmark.series.length - 1].benchmarkPl)}
                </div>
              </div>
            )}
            <div className="stat-card">
              <div className="stat-label">Avg result per trade</div>
              <div
                className={`stat-value ${(summary?.expectancy ?? 0) >= 0 ? 'pl-positive' : 'pl-negative'}`}
              >
                {summary?.expectancy === null || summary?.expectancy === undefined
                  ? '—'
                  : fmtSignedMoney(summary.expectancy)}
              </div>
              <div className="stat-footnote">Positive = the rules have an edge</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Sharpe ratio</div>
              <div className="stat-value">
                {summary?.sharpeRatio === null || summary?.sharpeRatio === undefined
                  ? '—'
                  : summary.sharpeRatio.toFixed(2)}
              </div>
              <div className="stat-footnote">Needs a few days of history</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Max drawdown</div>
              <div className="stat-value pl-negative">
                {summary?.maxDrawdownPct === null || summary?.maxDrawdownPct === undefined
                  ? '—'
                  : fmtPct(summary.maxDrawdownPct)}
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Avg win / avg loss</div>
              <div className="stat-value">
                <span className="pl-positive">{summary?.avgWin ? fmtSignedMoney(summary.avgWin) : '—'}</span>
                {' / '}
                <span className="pl-negative">{summary?.avgLoss ? fmtSignedMoney(summary.avgLoss) : '—'}</span>
              </div>
            </div>
            <div className="chart-legend">
              <span className="legend-swatch strategy" /> This strategy
              {chartLines && (
                <>
                  <span className="legend-swatch benchmark" /> S&amp;P 500
                </>
              )}
            </div>
            {legacy?.closedCount > 0 && (
              <p className="legacy-note">
                Old v1 rules (Sept–Dec 2026, $35 positions): {legacy.closedCount} trades,{' '}
                {fmtPct(legacy.winRate)} win rate, {fmtSignedMoney(legacy.totalRealizedPl)} total. Kept for the
                record, not counted above.
              </p>
            )}
          </div>
          <div className="chart-wrap">
            {chartLines ? (
              <LineChart series={benchmark.series} lines={chartLines} />
            ) : summary?.series?.length > 1 ? (
              <LineChart series={summary.series.map((s) => ({ strategyPl: s.cumulative }))} lines={[{ key: 'strategyPl' }]} />
            ) : (
              <div className="chart-empty">
                The chart starts with the first trade under the v2 rules. The bot only buys when every check passes.
              </div>
            )}
          </div>
        </div>
        <ExitBreakdown rows={summary?.byExit?.length ? summary.byExit : legacy?.byExit} legacy={!summary?.byExit?.length} />
      </div>
    </>
  )
}

// Where the position sits between its stop (-1R) and two times its risk (+2R).
function RProgress({ plan }) {
  const r = plan.rMultiple
  const pos = Math.min(100, Math.max(0, ((r + 1) / 3) * 100))
  return (
    <div className="r-progress" title={`${r >= 0 ? '+' : ''}${r.toFixed(2)}R: gain measured in units of the amount risked`}>
      <div className="r-track">
        <span className="r-mark r-mark-stop" style={{ left: '0%' }} />
        <span className="r-mark r-mark-entry" style={{ left: '33.3%' }} />
        <span className="r-mark r-mark-half" style={{ left: '66.6%' }} />
        <span className={`r-dot ${r >= 0 ? 'up' : 'down'}`} style={{ left: `${pos}%` }} />
      </div>
      <span className="r-label">
        {r >= 0 ? '+' : ''}
        {r.toFixed(1)}R{plan.partialTaken ? ' · half sold, trailing' : ''}
      </span>
    </div>
  )
}

function ExitBreakdown({ rows, legacy }) {
  if (!rows?.length) return null
  return (
    <div className="exit-breakdown">
      <h3>
        Results by exit type
        {legacy && <span className="count"> v1 rules, for reference until v2 has closed trades</span>}
      </h3>
      <div className="table-wrap">
        <table className="activity">
          <thead>
            <tr>
              <th>Exit</th>
              <th>Times</th>
              <th>Won</th>
              <th>Total P/L</th>
              <th>Avg per exit</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.category}>
                <td>{r.category}</td>
                <td>{r.count}</td>
                <td>{Math.round((r.wins / r.count) * 100)}%</td>
                <td className={r.totalPl >= 0 ? 'pl-positive' : 'pl-negative'}>{fmtSignedMoney(r.totalPl)}</td>
                <td className={r.avgPl >= 0 ? 'pl-positive' : 'pl-negative'}>{fmtSignedMoney(r.avgPl)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
