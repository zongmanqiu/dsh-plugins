import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')

function loadClientWithAudio() {
  const contexts = []
  class FakeAudioContext {
    constructor() {
      this.state = 'running'
      this.currentTime = 0
      this.destination = {}
      this.oscillators = []
      this.gains = []
      this.closed = false
      contexts.push(this)
    }
    createOscillator() {
      const node = {
        type: '',
        frequency: { setValueAtTime() {} },
        connect() {},
        start() {},
        stop() {},
      }
      this.oscillators.push(node)
      return node
    }
    createGain() {
      const node = {
        gain: {
          setValueAtTime() {},
          exponentialRampToValueAtTime(value) { contexts[contexts.length - 1].gains.push(value) },
        },
        connect() {},
      }
      return node
    }
    resume() { this.state = 'running'; return Promise.resolve() }
    suspend() { this.state = 'suspended'; return Promise.resolve() }
    close() { this.closed = true; this.state = 'closed'; return Promise.resolve() }
  }
  let registration
  const listeners = new Map()
  const sandbox = {
    window: {
      AudioContext: FakeAudioContext,
      __ModuleLoader__: { load(entry) { registration = entry } },
      addEventListener(name, listener) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(listener) },
      removeEventListener(name, listener) { listeners.get(name)?.delete(listener) },
    },
    setTimeout,
    clearTimeout,
    console,
  }
  vm.runInNewContext(source, sandbox)
  const React = {
    createElement() {},
    useState(initial) { return [initial, () => {}] },
    useEffect() {},
    useSyncExternalStore(_subscribe, get) { return get() },
  }
  const exports = registration.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require(${id})`)
  })
  return { exports, contexts, listeners }
}

function createStatusStore(initial = new Map()) {
  let snapshot = initial
  const listeners = new Set()
  return {
    store: {
      getSnapshot: () => snapshot,
      subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    },
    set(next) { snapshot = next; for (const listener of [...listeners]) listener() },
    listenerCount: () => listeners.size,
  }
}

const status = (overrides = {}) => ({
  running: false,
  pendingInteraction: undefined,
  completionUnread: false,
  completionFailed: false,
  ...overrides,
})

test('new pending interactions schedule the configured attention sound and cleanup releases audio', () => {
  const { exports, contexts, listeners } = loadClientWithAudio()
  const statusStore = createStatusStore()
  const ctx = {
    uiSession: { sessionStatus: statusStore.store },
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
  }
  const config = {
    notifySoundDone: 'chime',
    notifySoundFailed: 'urgent',
    notifySoundAttention: 'bell',
  }
  const stop = exports.__internals.startNotifySound(ctx, config)
  assert.equal(contexts.length, 0, 'baseline must not create an audio context')
  statusStore.set(new Map([['s1', status({ pendingInteraction: { key: 'ask-1', kind: 'approval' } })]]))
  assert.equal(contexts.length, 1)
  assert.equal(contexts[0].oscillators.length, 2, 'bell sound uses two scheduled tones')
  assert.ok(listeners.get('pointerdown')?.size > 0, 'first gesture unlock listener is installed')
  stop()
  assert.equal(statusStore.listenerCount(), 0)
  assert.equal(contexts[0].closed, true)
  assert.equal(listeners.get('pointerdown')?.size ?? 0, 0)
  statusStore.set(new Map([['s1', status()]]))
  statusStore.set(new Map([['s1', status({ completionUnread: true })]]))
  assert.equal(contexts[0].oscillators.length, 2, 'cleanup must stop scheduling further sounds')
})

test('sound choice off suppresses scheduling for that scenario', () => {
  const { exports, contexts } = loadClientWithAudio()
  const statusStore = createStatusStore()
  const ctx = {
    uiSession: { sessionStatus: statusStore.store },
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
  }
  const stop = exports.__internals.startNotifySound(ctx, {
    notifySoundDone: 'off',
    notifySoundFailed: 'off',
    notifySoundAttention: 'off',
  })
  statusStore.set(new Map([['s1', status({ pendingInteraction: { key: 'ask-1', kind: 'approval' } })]]))
  assert.equal(contexts.length, 0)
  stop()
})

test('total volume scales scheduled gain and clamps to 50%–200%', () => {
  const { exports, contexts } = loadClientWithAudio()
  const statusStore = createStatusStore()
  const ctx = {
    uiSession: { sessionStatus: statusStore.store },
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
  }
  const stop = exports.__internals.startNotifySound(ctx, {
    notifySoundDone: 'chime',
    notifySoundFailed: 'urgent',
    notifySoundAttention: 'bell',
    notifyVolume: 100,
  })
  statusStore.set(new Map([['s1', status({ pendingInteraction: { key: 'ask-1', kind: 'approval' } })]]))
  assert.equal(contexts[0].gains[0], 0.15)
  statusStore.set(new Map([['s1', status()]]))
  stop()

  const loud = loadClientWithAudio()
  const loudStore = createStatusStore()
  const stopLoud = loud.exports.__internals.startNotifySound({
    uiSession: { sessionStatus: loudStore.store },
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
  }, { notifySoundAttention: 'bell', notifyVolume: 200 })
  loudStore.set(new Map([['s1', status({ pendingInteraction: { key: 'ask-2', kind: 'approval' } })]]))
  assert.equal(loud.contexts[0].gains[0], 0.3)
  stopLoud()

  const quiet = loadClientWithAudio()
  const quietStore = createStatusStore()
  const stopQuiet = quiet.exports.__internals.startNotifySound({
    uiSession: { sessionStatus: quietStore.store },
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
  }, { notifySoundAttention: 'bell', notifyVolume: 400 })
  quietStore.set(new Map([['s1', status({ pendingInteraction: { key: 'ask-3', kind: 'approval' } })]]))
  assert.equal(quiet.contexts[0].gains[0], 0.3, '400% must clamp to 200%')
  stopQuiet()
})
