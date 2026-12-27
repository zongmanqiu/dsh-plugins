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

/** Number of checks made per configured sync interval (three for one day). */
export const CHECKS_PER_INTERVAL = 3

/**
 * How often a running DSH process re-checks whether a sync is due. The actual
 * upload still waits until the full everyDays interval has elapsed.
 */
export function checkIntervalMs(everyDays) {
  const days = Math.max(1, Number(everyDays) || 1)
  return days * DAY_MS / CHECKS_PER_INTERVAL
}

/**
 * Run task after firstDelayMs, then after each run settles wait intervalFor()
 * before arming the next check. Runs never overlap; a failed run still arms the
 * next check. The returned disposer cancels the pending timer and prevents any
 * later check. Native timers are used, so no DSH timer service is required.
 */
export function startRepeatingChecks(task, intervalFor, {
  firstDelayMs = 5000,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
} = {}) {
  let timer = null
  let stopped = false
  let running = false

  const schedule = (delay) => {
    if (stopped || timer !== null) return
    timer = setTimeoutImpl(() => {
      timer = null
      void tick()
    }, delay)
  }

  const tick = async () => {
    if (stopped || running) return
    running = true
    try {
      await task()
    } catch {
      // The task records its own error; a failed check must not stop the loop.
    } finally {
      running = false
    }
    if (!stopped) schedule(intervalFor())
  }

  schedule(firstDelayMs)
  return () => {
    stopped = true
    if (timer !== null) {
      clearTimeoutImpl(timer)
      timer = null
    }
  }
}
