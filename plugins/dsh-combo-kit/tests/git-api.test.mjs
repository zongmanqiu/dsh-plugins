import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')

function loadGitApi(fetchImpl) {
  let registration
  const sandbox = {
    window: { __ModuleLoader__: { load(entry) { registration = entry } } },
    console,
    fetch: fetchImpl,
    setTimeout(fn) { fn(); return 0 },
    clearTimeout() {},
  }
  vm.runInNewContext(source, sandbox)
  const React = {
    createElement() {},
    useState(initial) { return [initial, () => {}] },
    useEffect() {},
    useRef(value) { return { current: value } },
    useSyncExternalStore(_subscribe, get) { return get() },
  }
  const internals = registration.factory(id => {
    if (id === 'react') return React
    throw new Error(`unexpected require(${id})`)
  }).__internals
  return internals
}

const jsonResponse = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => body,
})

test('Git API uses the absolute host path and retries transient 404 on GET', async () => {
  let calls = 0
  const { gitApi, GIT_API } = loadGitApi(async () => {
    calls += 1
    return calls < 3 ? jsonResponse(404, { ok: false, error: 'HTTP 404' }) : jsonResponse(200, { ok: true, value: { tokenConfigured: true } })
  })
  assert.equal(GIT_API, '/dsh-git-sync/api')
  const result = await gitApi('status', 'GET')
  assert.equal(calls, 3)
  assert.equal(result.value.tokenConfigured, true)
})

test('Git API does not retry 404 on writes and surfaces the failure', async () => {
  let calls = 0
  const { gitApi } = loadGitApi(async () => {
    calls += 1
    return jsonResponse(404, { ok: false, error: 'HTTP 404' })
  })
  await assert.rejects(() => gitApi('settings', 'PUT', { autoSync: true }), /HTTP 404/)
  assert.equal(calls, 1)
})
