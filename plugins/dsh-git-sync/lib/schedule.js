import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DAY_MS = 86400000

export function statePath(profileDir) {
  return join(profileDir, '.plugin-sync-state.json')
}

export function loadState(profileDir) {
  const path = statePath(profileDir)
  if (!existsSync(path)) return {}
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return {}
  }
}

export function saveState(profileDir, state) {
  const path = statePath(profileDir)
  const temp = `${path}.tmp`
  writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', 'utf8')
  renameSync(temp, path)
}

export function shouldRunEveryDays(state, everyDays, now = new Date()) {
  const last = state.lastRunAt ? Date.parse(state.lastRunAt) : NaN
  if (!Number.isFinite(last)) return true
  return now.getTime() - last >= Math.max(1, Number(everyDays) || 1) * DAY_MS
}

/**
 * Delay the startup sync without depending on DSH's internal timer service.
 * The returned disposer is used by the plugin's effect cleanup.
 */
export function scheduleBoot(run, delayMs = 5000) {
  const timer = setTimeout(run, delayMs)
  return () => clearTimeout(timer)
}
