import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchJson } from '../lib/api'

const POLL_MS = 30000

function timeAgo(iso) {
  if (!iso) return 'never'
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hrs = Math.round(mins / 60)
  if (hrs < 48) return `${hrs} h ago`
  return `${Math.round(hrs / 24)} days ago`
}

function fmtWhen(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}

const VERDICT_LABEL = { bought: 'Bought', 'would buy': 'Would buy', blocked: 'Qualified, on hold', skip: 'Skipped' }

export default function BotStatus() {
  const [status, setStatus] = useState(null)

  useEffect(() => {
    const load = () => fetchJson('/api/trading-status').then(setStatus).catch(() => setStatus({ health: 'unknown' }))
    load()
    const id = setInterval(load, POLL_MS)
    return () => clearInterval(id)
  }, [])

  if (!status) return null
  const hb = status.heartbeat
  const lastRun = hb?.result === 'ran' ? hb : null

  const headline = {
    running: ['Running', `Last check ${timeAgo(hb?.at)}. Checks every 5 minutes while the market is open.`],
    stale: [
      'Not running on schedule',
      `Last check ${timeAgo(hb?.at)}. The market is open but the scheduler hasn't triggered the bot recently.`,
    ],
    closed: ['Market closed', `Opens ${fmtWhen(status.nextOpen)}. The bot waits and does nothing until then.`],
    paused: ['Paused', 'Auto-trading is switched off. Use the switch in the header to resume.'],
    unknown: ['Status unavailable', 'Could not reach the status endpoint.'],
  }[status.health] || ['Unknown', '']

  return (
    <div className={`panel panel-full bot-status bot-status-${status.health}`}>
      <div className="bot-status-head">
        <span className="status-dot" aria-hidden="true" />
        <div>
          <div className="bot-status-title">Bot: {headline[0]}</div>
          <div className="bot-status-sub">{headline[1]}</div>
        </div>
        {lastRun && (
          <div className="bot-status-counts">
            <div>
              <strong>{lastRun.evaluated ?? 0}</strong> screened
            </div>
            <div>
              <strong>{lastRun.qualified ?? 0}</strong> passed
            </div>
            <div>
              <strong>{lastRun.slotsLeft ?? 0}</strong> slots free
            </div>
          </div>
        )}
      </div>

      {lastRun?.gates?.length > 0 && (
        <div className="bot-gates">
          <div className="bot-section-label">Why it isn't buying right now</div>
          <ul>
            {lastRun.gates.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </div>
      )}

      {lastRun?.actions?.length > 0 && (
        <div className="bot-actions">
          <div className="bot-section-label">What it did on its last check</div>
          <ul>
            {lastRun.actions.map((a, i) => (
              <li key={`${a.symbol}-${i}`}>
                <Link to={`/stock/${a.symbol}`}>{a.symbol}</Link>: {a.action}. {a.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {lastRun?.decisions?.length > 0 && (
        <details className="bot-decisions">
          <summary>How it judged each trending stock ({lastRun.decisions.length} shown)</summary>
          <div className="table-wrap">
            <table className="activity">
              <tbody>
                {lastRun.decisions.map((d) => (
                  <tr key={d.symbol}>
                    <td>
                      <Link to={`/stock/${d.symbol}`}>{d.symbol}</Link>
                    </td>
                    <td>
                      <span className={`verdict verdict-${d.verdict.replace(' ', '-')}`}>{VERDICT_LABEL[d.verdict]}</span>
                    </td>
                    <td className="reason-cell">{d.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  )
}
