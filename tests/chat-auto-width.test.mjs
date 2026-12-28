import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'dsh-chat-auto-width')
const source = readFileSync(join(pluginDir, 'client.js'), 'utf8')

function createHarness() {
  const styles = []
  const warnings = []
  const cleanups = []
  const observers = []
  const frames = new Map()
  let nextFrameId = 1

  const document = {
    documentElement: {},
    mainElement: null,
    head: {
      querySelectorAll() {
        return styles.filter(style => !style.removed)
      },
      append(node) {
        styles.push(node)
      },
    },
    createElement(tagName) {
      const element = {
        tagName: tagName.toUpperCase(),
        dataset: {},
        textContent: '',
        removed: false,
        remove() {
          element.removed = true
          const index = styles.indexOf(element)
          if (index >= 0) styles.splice(index, 1)
        },
      }
      return element
    },
    querySelector(selector) {
      if (selector.includes('data-conversation-variant')) return this.mainElement
      return null
    },
  }

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback
      this.disconnected = false
      observers.push(this)
    }
    observe(target, options) {
      this.target = target
      this.options = options
    }
    disconnect() {
      this.disconnected = true
    }
    trigger() {
      if (!this.disconnected) this.callback([])
    }
  }

  function requestAnimationFrame(callback) {
    const id = nextFrameId++
    frames.set(id, { callback, cancelled: false })
    return id
  }
  function cancelAnimationFrame(id) {
    const frame = frames.get(id)
    if (frame) frame.cancelled = true
    frames.delete(id)
  }
  function runFrame() {
    const first = frames.entries().next()
    if (first.done) return false
    const [id, frame] = first.value
    frames.delete(id)
    if (!frame.cancelled) frame.callback(16)
    return true
  }
  function flushFrames(limit = 10) {
    let count = 0
    while (count < limit && runFrame()) count++
  }

  let registered
  const context = {
    window: {
      __ModuleLoader__: {
        load(definition) {
          registered = definition
        },
      },
    },
    document,
    MutationObserver: FakeMutationObserver,
    requestAnimationFrame,
    cancelAnimationFrame,
    getComputedStyle(element) {
      return {
        getPropertyValue(name) {
          return element.computed?.[name] ?? ''
        },
      }
    },
    console: {
      warn(...args) {
        warnings.push(args.join(' '))
      },
    },
  }
  vm.runInNewContext(source, context, { filename: 'dsh-chat-auto-width/client.js' })
  const factory = registered.factory()
  const ctx = {
    effect(fn) {
      const cleanup = fn()
      cleanups.push(cleanup)
      return cleanup
    },
  }
  factory.apply(ctx)

  return {
    document,
    styles,
    warnings,
    cleanups,
    observers,
    factory,
    runFrame,
    flushFrames,
    pendingFrames: () => frames.size,
  }
}

test('injects the stylesheet and keeps it when the host exposes width variables', () => {
  const harness = createHarness()
  assert.deepEqual([...harness.factory.inject], ['slots'])
  assert.equal(harness.styles.length, 1)
  assert.equal(harness.styles[0].dataset.plugin, 'dsh-chat-auto-width')
  assert.match(harness.styles[0].textContent, /--dsh-chat-content-width-resolved/)

  const observer = harness.observers.at(-1)
  harness.document.mainElement = {
    computed: {
      '--dsh-conversation-column-width': '1200px',
      '--dsh-conversation-viewport-width': '1200px',
    },
  }
  observer.trigger()
  harness.flushFrames()

  assert.equal(harness.styles[0].removed, false)
  assert.equal(harness.styles.length, 1)
  assert.equal(observer.disconnected, true)
  assert.equal(harness.warnings.length, 0)
})

test('reserves enough gutter on each side for the DSH turn navigator to remain visible', () => {
  const harness = createHarness()
  const css = harness.styles[0].textContent
  const column = css.match(/calc\(var\(--dsh-conversation-column-width, 0px\)\s*-\s*(\d+)px\)/)
  const viewport = css.match(/calc\(var\(--dsh-conversation-viewport-width, 0px\)\s*-\s*(\d+)px\s*-\s*var\(--dsh-chat-end-reserve, 0px\)\)/)
  assert.ok(column, 'column width reserve was not found')
  assert.ok(viewport, 'viewport width reserve was not found')
  const reserved = Number(column[1])
  assert.equal(Number(viewport[1]), reserved)
  assert.ok(reserved / 2 >= 74, `per-side gutter must stay at least 74px (DSH hides the rail below that), got ${reserved / 2}px`)

  const probe = css.match(/- var\(--dsh-composer-side-clearance, 16px\)\s*-\s*16px\s*-\s*(\d+)px\s*-\s*var\(--panel-clear, 40px\)/)
  assert.ok(probe, 'panel probe rail reserve was not found')
  assert.ok(Number(probe[1]) >= 42, `panel probe must add enough reserve to keep the rail visible while docked, got ${probe[1]}px`)
})

test('removes its stylesheet and warns once when the host width variables are missing', () => {
  const harness = createHarness()
  const observer = harness.observers.at(-1)
  harness.document.mainElement = { computed: {} }

  observer.trigger()
  harness.flushFrames(10)

  assert.equal(harness.styles.length, 0)
  assert.equal(harness.warnings.length, 1)
  assert.match(harness.warnings[0], /dsh-chat-auto-width/)
  assert.match(harness.warnings[0], /--dsh-conversation-column-width/)
  assert.equal(observer.disconnected, true)
  assert.equal(harness.pendingFrames(), 0)
})

test('a zero-width computation counts as missing, not as a usable host axis', () => {
  const harness = createHarness()
  harness.document.mainElement = {
    computed: {
      '--dsh-conversation-column-width': '0px',
      '--dsh-conversation-viewport-width': '800px',
    },
  }

  harness.observers.at(-1).trigger()
  harness.flushFrames(10)

  assert.equal(harness.styles.length, 0)
  assert.equal(harness.warnings.length, 1)
})

test('does not decide while no main conversation exists and checks once one appears', () => {
  const harness = createHarness()
  const observer = harness.observers.at(-1)

  observer.trigger()
  harness.flushFrames(10)
  assert.equal(harness.styles.length, 1)
  assert.equal(harness.warnings.length, 0)
  assert.equal(observer.disconnected, false)

  harness.document.mainElement = {
    computed: {
      '--dsh-conversation-column-width': '1280px',
      '--dsh-conversation-viewport-width': '1280px',
    },
  }
  observer.trigger()
  harness.flushFrames(10)
  assert.equal(harness.styles.length, 1)
  assert.equal(observer.disconnected, true)
})

test('cleanup removes the stylesheet, disconnects the observer and cancels pending frames', () => {
  const harness = createHarness()
  const observer = harness.observers.at(-1)
  harness.document.mainElement = { computed: {} }
  observer.trigger()
  assert.equal(harness.pendingFrames(), 1)

  harness.cleanups.at(-1)()

  assert.equal(harness.styles.length, 0)
  assert.equal(observer.disconnected, true)
  assert.equal(harness.pendingFrames(), 0)
  harness.flushFrames(10)
  assert.equal(harness.warnings.length, 0)
})
