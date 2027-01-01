import test from 'node:test'
import assert from 'node:assert/strict'
import { createCatalogFetch, detectSystemProxy } from '../plugin-catalog.js'

test('detectSystemProxy reads env and Windows WinINET settings with safe normalization', () => {
  assert.equal(detectSystemProxy({ HTTPS_PROXY: 'http://127.0.0.1:7897' }, 'win32', () => undefined), 'http://127.0.0.1:7897')
  assert.equal(detectSystemProxy({ https_proxy: '127.0.0.1:10808' }, 'linux', () => undefined), 'http://127.0.0.1:10808')
  assert.equal(detectSystemProxy({}, 'win32', () => 'http=127.0.0.1:7897;https=127.0.0.1:7898'), 'http://127.0.0.1:7898')
  assert.equal(detectSystemProxy({}, 'win32', () => '127.0.0.1:7897'), 'http://127.0.0.1:7897')
  assert.equal(detectSystemProxy({}, 'win32', () => undefined), undefined)
  assert.equal(detectSystemProxy({}, 'linux', () => '127.0.0.1:7897'), undefined)
  assert.equal(detectSystemProxy({}, 'win32', () => 'not-a-proxy'), undefined)
})

test('createCatalogFetch uses the proxy, falls back to direct, and enforces timeout', async () => {
  const response = () => ({ ok: true, status: 200, text: async () => '{"rows":[]}' })
  const ok = { ok: true, status: 200, text: '{"rows":[]}' }
  const proxiedFetch = async () => response()
  const directFetch = async () => { throw new Error('direct should not be called') }
  const fetchJson = createCatalogFetch({ proxyUrl: 'http://127.0.0.1:7897', proxiedFetch, directFetch })
  assert.deepEqual(await fetchJson('https://awesome-dsh-plugin.com/plugins.json'), ok)

  let directCalls = 0
  const fallback = createCatalogFetch({
    proxyUrl: 'http://127.0.0.1:7897',
    proxiedFetch: async () => { throw new Error('proxy down') },
    directFetch: async () => { directCalls += 1; return response() },
  })
  assert.deepEqual(await fallback('https://unpkg.com/dsh-plugin-catalog@latest/plugins.json'), ok)
  assert.equal(directCalls, 1)

  const timedOut = createCatalogFetch({
    proxyUrl: undefined,
    proxiedFetch: null,
    directFetch: (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))),
    timeoutMs: 20,
  })
  await assert.rejects(() => timedOut('https://example.com/plugins.json'), /aborted/)
})
