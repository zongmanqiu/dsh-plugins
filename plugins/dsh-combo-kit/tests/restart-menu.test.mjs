import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')

function loadInternals(storage) {
  let registration
  const sandbox = {
    window: { __ModuleLoader__: { load(entry) { registration = entry } } },
    console,
    localStorage: storage,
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
  return registration.factory(id => {
    if (id === 'react') return React
    throw new Error(`unexpected require(${id})`)
  }).__internals
}

function makeStorage() {
  const map = new Map()
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
  }
}

test('refresh marker remembers and clears the session id', () => {
  const storage = makeStorage()
  const { writeRefreshMarker, readRefreshMarker, clearRefreshMarker } = loadInternals(storage)
  assert.equal(readRefreshMarker(), null)
  writeRefreshMarker('session-1')
  assert.equal(readRefreshMarker().sessionId, 'session-1')
  clearRefreshMarker()
  assert.equal(readRefreshMarker(), null)
})

test('expired refresh marker is dropped', () => {
  const storage = makeStorage()
  const { readRefreshMarker } = loadInternals(storage)
  storage.setItem('dsh-combo-kit:refresh-session', JSON.stringify({ sessionId: 'old', at: Date.now() - 200000 }))
  assert.equal(readRefreshMarker(), null)
  assert.equal(storage.getItem('dsh-combo-kit:refresh-session'), null)
})

test('restorePendingRefresh retries uiWorkspace.openSession then clears the marker', () => {
  const storage = makeStorage()
  const { writeRefreshMarker, readRefreshMarker, restorePendingRefresh } = loadInternals(storage)
  writeRefreshMarker('session-2')
  const opened = []
  let attempts = 0
  const ctx = {
    get(name) {
      return name === 'uiWorkspace' ? {
        openSession(id) {
          attempts += 1
          if (attempts < 3) throw new Error('workspace not mounted yet')
          opened.push(id)
        },
      } : undefined
    },
  }
  const stop = restorePendingRefresh(ctx)
  assert.deepEqual(opened, ['session-2'])
  assert.equal(attempts, 3)
  assert.equal(readRefreshMarker(), null)
  stop()
})
