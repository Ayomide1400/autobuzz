import { useEffect, useState } from 'react'
import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { fetchJson } from '../lib/api'
import Ticker from './Ticker'

export default function Layout() {
  const [enabled, setEnabled] = useState(null)
  const [toggling, setToggling] = useState(false)
  const [query, setQuery] = useState('')
  const [marketOpen, setMarketOpen] = useState(null)
  const navigate = useNavigate()

  useEffect(() => {
    fetchJson('/api/trading-status').then((d) => setEnabled(d.enabled))
    fetchJson('/api/account')
      .then((d) => setMarketOpen(d.marketOpen))
      .catch(() => setMarketOpen(null))
  }, [])

  async function handleToggle() {
    setToggling(true)
    try {
      const next = !enabled
      const data = await fetchJson('/api/trading-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      })
      setEnabled(data.enabled)
    } finally {
      setToggling(false)
    }
  }

  async function handleSearch(e) {
    e.preventDefault()
    const text = query.trim()
    if (!text) return
    setQuery('')
    try {
      const resolved = await fetchJson(`/api/trending?resolve=${encodeURIComponent(text)}`)
      navigate(`/stock/${resolved.symbol}`)
    } catch {
      // Resolution failed — still try it as a literal ticker rather than
      // dead-ending the search.
      navigate(`/stock/${text.toUpperCase()}`)
    }
  }

  return (
    <div className="app">
      <Ticker />

      <header className="header">
        <div className="brand">
          <div className="brand-mark">
            <svg width="22" height="22" viewBox="0 0 22 22" fill="none">
              <path d="M3 15 L8.5 9.5 L12 13 L19 5" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M14.5 5 H19 V9.5" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div>
            <div className="brand-name">autobuzz</div>
            <div className="brand-sub">buzz-driven paper trading</div>
          </div>
        </div>

        <form className="search-form" onSubmit={handleSearch}>
          <input
            type="text"
            placeholder="Search a symbol…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </form>

        <div className="header-right">
          {marketOpen !== null && (
            <span className={`market-badge ${marketOpen ? 'open' : 'closed'}`}>
              Market {marketOpen ? 'Open' : 'Closed'}
            </span>
          )}
          <span className="paper-badge">Paper trading only</span>
          <div className="toggle-wrap">
            <span className={`toggle-label ${enabled ? 'active' : 'paused'}`}>
              {enabled === null ? 'Loading…' : enabled ? 'Auto-trading ON' : 'Paused'}
            </span>
            <button
              className={`switch ${enabled ? 'on' : ''}`}
              onClick={handleToggle}
              disabled={enabled === null || toggling}
              aria-label="Toggle auto-trading"
            />
          </div>
        </div>
      </header>

      <nav className="main-nav">
        <NavLink to="/" end>
          Dashboard
        </NavLink>
        <NavLink to="/watchlist">Watchlist</NavLink>
        <NavLink to="/market">Market</NavLink>
        <NavLink to="/history">History</NavLink>
        <NavLink to="/settings">Settings</NavLink>
      </nav>

      <Outlet />

      <div className="footer">
        autobuzz · Paper trading via Alpaca · Not investment advice
      </div>
    </div>
  )
}
