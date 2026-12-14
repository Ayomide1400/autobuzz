import { useEffect, useState } from 'react'
import { fetchJson, fmtPct } from '../lib/api'

const money = (v) => `$${Number(v).toLocaleString()}`
const pct = (v) => fmtPct(v)
const num = (v) => v
const mins = (v) => `${v} min`
const days = (v) => `${v} days`
const times = (v) => `${v}x`

const GROUPS = [
  {
    title: 'Position sizing',
    fields: [
      { key: 'riskPerTradePct', label: 'Risk per trade (of equity, if the stop is hit)', min: 0.001, max: 0.02, step: 0.001, format: pct },
      { key: 'maxPositionPct', label: 'Largest single position (of equity)', min: 0.02, max: 0.25, step: 0.01, format: pct },
      { key: 'maxOpenPositions', label: 'Max open positions', min: 1, max: 15, step: 1, format: num },
      { key: 'maxPerSector', label: 'Max positions in one sector', min: 1, max: 15, step: 1, format: num },
    ],
  },
  {
    title: 'Entry rules',
    fields: [
      { key: 'minPrice', label: 'Minimum share price', min: 1, max: 100, step: 1, format: money },
      { key: 'minDayChangePct', label: 'Minimum gain on the day', min: 0, max: 0.15, step: 0.005, format: pct },
      { key: 'maxDayChangePct', label: "Maximum gain on the day (don't chase)", min: 0.03, max: 0.5, step: 0.01, format: pct },
      { key: 'minRelVolume', label: 'Volume vs. normal (relative volume)', min: 0, max: 10, step: 0.5, format: times },
      { key: 'minAvgDollarVolume', label: 'Min avg daily $ volume (IEX feed)', min: 0, max: 5_000_000, step: 50_000, format: money },
      { key: 'skipFirstMinutes', label: 'Skip after the open', min: 0, max: 120, step: 5, format: mins },
      { key: 'skipLastMinutes', label: 'No buys before the close', min: 0, max: 120, step: 5, format: mins },
      { key: 'earningsBlackoutDays', label: 'Avoid stocks reporting earnings within', min: 0, max: 10, step: 1, format: days },
    ],
  },
  {
    title: 'Exit rules',
    fields: [
      { key: 'atrStopMultiple', label: 'Stop distance (x average daily range)', min: 0.5, max: 5, step: 0.25, format: times },
      { key: 'minStopPct', label: 'Tightest allowed stop', min: 0.01, max: 0.2, step: 0.005, format: pct },
      { key: 'maxStopPct', label: 'Widest allowed stop', min: 0.02, max: 0.3, step: 0.01, format: pct },
      { key: 'partialAtR', label: 'Sell half at a gain of (x the risk)', min: 0.5, max: 5, step: 0.25, format: (v) => `${v}R` },
      { key: 'maxHoldDays', label: 'Exit if no progress after', min: 1, max: 30, step: 1, format: days },
      { key: 'maxRunnerDays', label: 'Max days to hold the trailing half', min: 1, max: 60, step: 1, format: days },
    ],
  },
  {
    title: 'Market-wide safety',
    fields: [
      { key: 'regimeSmaDays', label: 'S&P 500 must be above its N-day average', min: 5, max: 200, step: 5, format: days },
      { key: 'regimeMaxSpyDrop', label: 'No buys if the S&P 500 is down more than', min: 0.005, max: 0.1, step: 0.005, format: pct },
      { key: 'fearSpikePct', label: 'No buys if fear (VIXY) is above its average by', min: 0.05, max: 1, step: 0.05, format: pct },
      { key: 'dailyLossLimitPct', label: 'Stop buying for the day after losing', min: 0.005, max: 0.1, step: 0.005, format: pct },
    ],
  },
]

export default function Settings() {
  const [config, setConfig] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    fetchJson('/api/config').then(setConfig)
  }, [])

  function updateField(key, value) {
    setConfig((c) => ({ ...c, [key]: Number(value) }))
    setSaved(false)
  }

  async function handleSave() {
    setSaving(true)
    setError(null)
    try {
      const next = await fetchJson('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      })
      setConfig(next)
      setSaved(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  if (!config) return <div className="empty-state">Loading settings…</div>

  return (
    <div className="panel panel-full">
      <div className="panel-title">
        <h2>Strategy settings</h2>
      </div>
      <p className="panel-note">
        Every rule the bot uses lives here. It only acts while the market is open, and changes apply on its next
        run. Saving asks for the admin key.
      </p>

      {GROUPS.map((g) => (
        <section key={g.title} className="settings-group">
          <h3 className="settings-group-title">{g.title}</h3>
          <div className="settings-grid">
            {g.fields.map((f) => (
              <div className="settings-row" key={f.key}>
                <div className="settings-label">
                  <span>{f.label}</span>
                  <span className="settings-value">{f.format(config[f.key])}</span>
                </div>
                <input
                  type="range"
                  min={f.min}
                  max={f.max}
                  step={f.step}
                  value={config[f.key]}
                  onChange={(e) => updateField(f.key, e.target.value)}
                />
              </div>
            ))}
          </div>
        </section>
      ))}

      <button className="save-btn" onClick={handleSave} disabled={saving}>
        {saving ? 'Saving…' : 'Save settings'}
      </button>
      {saved && <span className="trade-message">Saved. Takes effect on the bot's next run.</span>}
      {error && <span className="trade-message pl-negative">{error}</span>}
    </div>
  )
}
