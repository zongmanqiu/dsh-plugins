import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { getToken, setToken } from '../plugins/dsh-git-sync/lib/credentials.js'
import { registerApi } from '../plugins/dsh-git-sync/lib/api.js'
import { checkIntervalMs, startRepeatingChecks } from '../plugins/dsh-git-sync/lib/schedule.js'

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'dsh-git-sync')

function createFakeTimers() {
  const timers = new Map()
  let nextId = 1
  return {
    setTimeout(fn, ms) {
      const id = nextId++
      timers.set(id, { fn, ms })
      return id
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    delays() {
      return [...timers.values()].map(timer => timer.ms)
    },
    size() {
      return timers.size
    },
    async fireNext() {
      const first = timers.entries().next()
      assert.equal(first.done, false, 'expected a pending timer')
      const [id, timer] = first.value
      timers.delete(id)
      timer.fn()
      await new Promise(resolve => setTimeout(resolve, 0))
    },
  }
}

test('dsh-git-sync host entry declares only the core tools service', async () => {
  const module = await import(`${pathToFileURL(join(pluginDir, 'index.js')).href}?t=${Date.now()}`)
  assert.equal(typeof module.apply, 'function')
  assert.deepEqual(module.inject, ['tools'])
})

test('startup no longer calls timer-service helpers and uses the repeating scheduler', () => {
  const source = readFileSync(join(pluginDir, 'index.js'), 'utf8')
  assert.doesNotMatch(source, /ctx\.timeout\(/)
  assert.doesNotMatch(source, /ctx\.timer\b/)
  assert.doesNotMatch(source, /scheduleBoot/)
  assert.match(source, /startRepeatingChecks\(/)
  assert.match(source, /checkIntervalMs\(/)
})

test('checkIntervalMs checks three times per configured day interval', () => {
  assert.equal(checkIntervalMs(1), 8 * 60 * 60 * 1000)
  assert.equal(checkIntervalMs(2), 16 * 60 * 60 * 1000)
  assert.equal(checkIntervalMs(3), 24 * 60 * 60 * 1000)
  assert.equal(checkIntervalMs(30), 10 * 24 * 60 * 60 * 1000)
  assert.equal(checkIntervalMs(0), 8 * 60 * 60 * 1000)
})

test('repeating checks use the boot delay once, then recompute the interval before every wait', async () => {
  const timers = createFakeTimers()
  let calls = 0
  let interval = 100
  const stop = startRepeatingChecks(() => { calls++ }, () => interval, {
    firstDelayMs: 5000,
    setTimeoutImpl: timers.setTimeout,
    clearTimeoutImpl: timers.clearTimeout,
  })
  assert.deepEqual(timers.delays(), [5000])
  await timers.fireNext()
  assert.equal(calls, 1)
  assert.deepEqual(timers.delays(), [100])
  interval = 200
  await timers.fireNext()
  assert.equal(calls, 2)
  assert.deepEqual(timers.delays(), [200])
  stop()
})

test('a failing check does not stop the next periodic check', async () => {
  const timers = createFakeTimers()
  let calls = 0
  const stop = startRepeatingChecks(async () => {
    calls++
    if (calls === 1) throw new Error('network down')
  }, () => 100, {
    firstDelayMs: 1,
    setTimeoutImpl: timers.setTimeout,
    clearTimeoutImpl: timers.clearTimeout,
  })
  await timers.fireNext()
  assert.equal(calls, 1)
  assert.deepEqual(timers.delays(), [100])
  await timers.fireNext()
  assert.equal(calls, 2)
  assert.deepEqual(timers.delays(), [100])
  stop()
})

test('a slow check is not re-entered and the next wait starts only after it settles', async () => {
  const timers = createFakeTimers()
  let calls = 0
  let release
  const stop = startRepeatingChecks(() => {
    calls++
    return new Promise(resolve => { release = resolve })
  }, () => 100, {
    firstDelayMs: 1,
    setTimeoutImpl: timers.setTimeout,
    clearTimeoutImpl: timers.clearTimeout,
  })
  await timers.fireNext()
  assert.equal(calls, 1)
  assert.equal(timers.size(), 0)
  release()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(timers.delays(), [100])
  stop()
})

test('disposing cancels the pending timer and prevents further checks', async () => {
  const timers = createFakeTimers()
  let calls = 0
  const stop = startRepeatingChecks(() => { calls++ }, () => 100, {
    firstDelayMs: 5000,
    setTimeoutImpl: timers.setTimeout,
    clearTimeoutImpl: timers.clearTimeout,
  })
  stop()
  assert.equal(timers.size(), 0)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(calls, 0)
})

test('credential lookup degrades when the optional credentials service is absent', async () => {
  const ctx = { get: () => undefined }
  assert.equal(await getToken(ctx), '')
  await assert.rejects(() => setToken(ctx, 'token'), /credential service is unavailable/)
})

test('API registration is skipped when the optional webServer service is absent', () => {
  const ctx = { get: () => undefined }
  assert.doesNotThrow(() => registerApi(ctx, {}, async () => ''))
})
