import test from 'node:test'
import assert from 'node:assert/strict'
import { createFeatureSupervisor } from '../index.js'

function makeFiber(log, id) {
  return {
    async dispose() {
      log.push(`dispose:${id}`)
    },
  }
}

test('supervisor mounts enabled features and skips disabled ones', async () => {
  const log = []
  const ctx = {
    plugin(plugin, config) {
      log.push(`mount:${plugin.id}:${JSON.stringify(config)}`)
      return makeFiber(log, plugin.id)
    },
  }
  const supervisor = createFeatureSupervisor({
    ctx,
    definitions: [
      { id: 'a', enabled: () => true, load: async () => ({ plugin: { id: 'a' }, config: { n: 1 } }) },
      { id: 'b', enabled: () => false, load: async () => ({ plugin: { id: 'b' }, config: {} }) },
    ],
  })
  await supervisor.sync()
  assert.deepEqual(log, ['mount:a:{"n":1}'])
  await supervisor.dispose()
  assert.deepEqual(log, ['mount:a:{"n":1}', 'dispose:a'])
})

test('definitions without an enabled predicate are always mounted', async () => {
  const log = []
  const ctx = {
    plugin(plugin) {
      log.push(`mount:${plugin.id}`)
      return makeFiber(log, plugin.id)
    },
  }
  const supervisor = createFeatureSupervisor({
    ctx,
    definitions: [{ id: 'git', load: async () => ({ plugin: { id: 'git' }, config: {} }) }],
  })
  await supervisor.sync()
  assert.deepEqual(log, ['mount:git'])
  await supervisor.dispose()
  assert.deepEqual(log, ['mount:git', 'dispose:git'])
})

test('toggling off disposes a feature and toggling on mounts it again', async () => {
  const log = []
  let want = true
  const ctx = {
    plugin(plugin) {
      log.push(`mount:${plugin.id}`)
      return makeFiber(log, plugin.id)
    },
  }
  const supervisor = createFeatureSupervisor({
    ctx,
    definitions: [{ id: 'a', enabled: () => want, load: async () => ({ plugin: { id: 'a' }, config: {} }) }],
  })
  await supervisor.sync()
  want = false
  await supervisor.sync()
  want = true
  await supervisor.sync()
  assert.deepEqual(log, ['mount:a', 'dispose:a', 'mount:a'])
  await supervisor.dispose()
  assert.deepEqual(log, ['mount:a', 'dispose:a', 'mount:a', 'dispose:a'])
})

test('a feature load failure is reported without blocking other features', async () => {
  const warnings = []
  const log = []
  const ctx = {
    plugin(plugin) {
      log.push(`mount:${plugin.id}`)
      return makeFiber(log, plugin.id)
    },
  }
  const supervisor = createFeatureSupervisor({
    ctx,
    warn: (message, error) => warnings.push([message, error.message]),
    definitions: [
      { id: 'broken', enabled: () => true, load: async () => { throw new Error('boom') } },
      { id: 'ok', enabled: () => true, load: async () => ({ plugin: { id: 'ok' }, config: {} }) },
    ],
  })
  await supervisor.sync()
  assert.deepEqual(log, ['mount:ok'])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0][0], /broken/)
  assert.equal(warnings[0][1], 'boom')
  await supervisor.dispose()
})

test('a feature switched off while loading is not mounted', async () => {
  const log = []
  let want = true
  let release
  const gate = new Promise(resolve => { release = resolve })
  const ctx = {
    plugin(plugin) {
      log.push(`mount:${plugin.id}`)
      return makeFiber(log, plugin.id)
    },
  }
  const supervisor = createFeatureSupervisor({
    ctx,
    definitions: [{
      id: 'a',
      enabled: () => want,
      load: async () => {
        await gate
        return { plugin: { id: 'a' }, config: {} }
      },
    }],
  })
  const pending = supervisor.sync()
  want = false
  release()
  await pending
  assert.deepEqual(log, [])
  await supervisor.dispose()
})

test('disposed supervisor ignores further syncs', async () => {
  const log = []
  const ctx = {
    plugin(plugin) {
      log.push(`mount:${plugin.id}`)
      return makeFiber(log, plugin.id)
    },
  }
  const supervisor = createFeatureSupervisor({
    ctx,
    definitions: [{ id: 'a', enabled: () => true, load: async () => ({ plugin: { id: 'a' }, config: {} }) }],
  })
  await supervisor.sync()
  await supervisor.dispose()
  await supervisor.sync()
  assert.deepEqual(log, ['mount:a', 'dispose:a'])
})
