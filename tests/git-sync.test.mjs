import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { getToken, setToken } from '../plugins/dsh-git-sync/lib/credentials.js'
import { registerApi } from '../plugins/dsh-git-sync/lib/api.js'
import { scheduleBoot } from '../plugins/dsh-git-sync/lib/schedule.js'

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'dsh-git-sync')
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

test('dsh-git-sync host entry declares only the core tools service', async () => {
  const module = await import(`${pathToFileURL(join(pluginDir, 'index.js')).href}?t=${Date.now()}`)
  assert.equal(typeof module.apply, 'function')
  assert.deepEqual(module.inject, ['tools'])
})

test('startup no longer calls timer-service helpers', () => {
  const source = readFileSync(join(pluginDir, 'index.js'), 'utf8')
  assert.doesNotMatch(source, /ctx\.timeout\(/)
  assert.doesNotMatch(source, /ctx\.timer\b/)
})

test('scheduleBoot runs its callback once after the delay', async () => {
  let calls = 0
  const cancel = scheduleBoot(() => { calls++ }, 5)
  assert.equal(typeof cancel, 'function')
  await sleep(30)
  assert.equal(calls, 1)
})

test('scheduleBoot cancellation prevents the callback', async () => {
  let calls = 0
  const cancel = scheduleBoot(() => { calls++ }, 15)
  cancel()
  await sleep(40)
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
