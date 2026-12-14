import { readJson, writeJson } from './githubState.js'

const STATE_PATH = 'state/heartbeat.json'

export function getHeartbeat() {
  return readJson(STATE_PATH, null)
}

// Gate text carries live numbers (SPY price etc.); compare the wording only.
const shape = (gates = []) => gates.map((g) => g.replace(/-?[\d.,$%]+/g, '#')).join('|')

// Every state write is a commit, so don't write on every 5-minute run.
// Write when something happened or the situation changed; otherwise at
// most every 30 min while trading (every 6 h while closed/paused).
export async function recordHeartbeat(entry) {
  const prev = await getHeartbeat().catch(() => null)
  const ageMs = prev?.at ? Date.now() - new Date(prev.at).getTime() : Infinity
  const changed =
    !prev ||
    prev.result !== entry.result ||
    shape(prev.gates) !== shape(entry.gates) ||
    (entry.bought?.length ?? 0) > 0 ||
    (entry.sold?.length ?? 0) > 0 ||
    (entry.actions?.length ?? 0) > 0 ||
    (entry.errors?.length ?? 0) > 0
  const due = ageMs > (entry.result === 'ran' ? 30 * 60_000 : 6 * 3_600_000)
  if (!changed && !due) return false
  await writeJson(STATE_PATH, entry, `chore: bot heartbeat (${entry.result})`)
  return true
}
