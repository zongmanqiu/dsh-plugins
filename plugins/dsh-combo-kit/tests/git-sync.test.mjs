import test from 'node:test'
import {
  name as gitSyncName, inject as gitSyncInject, apply as gitSyncApply,
  ConfigError, DEFAULT_CONFIG, normalizeConfig, publicConfig,
  CREDENTIAL_KEY, createAskPass, getToken, setToken,
  registerApi, checkIntervalMs, shouldRunEveryDays, startRepeatingChecks, statePath,
  createService, collectBackup, pluginVersion, writeRepoDocs, snapshotDir
} from '../git-sync.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const featureDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const indexUrl = pathToFileURL(join(featureDir, 'git-sync.js'))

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

function createFakeCtx({ profileDir, editorState = {}, withWebServer = true, withCredentials = false, fiberEntry } = {}) {
  const effects = []
  const tools = []
  const routes = []
  const editorCalls = []
  const records = new Map()
  const credentials = {
    async readRecord(key) { return records.get(key) },
    async deleteRecord(key) { records.delete(key) },
    async modifyRecord(key, updater) { records.set(key, updater(records.get(key))) },
  }
  const toolsService = { register: tool => { tools.push(tool); return () => {} } }
  const ctx = {
    tools: toolsService,
    fiber: fiberEntry === undefined ? undefined : { entry: fiberEntry },
    effect(fn, label) {
      const dispose = fn()
      effects.push({ label, dispose })
      return dispose
    },
    get(service) {
      switch (service) {
        case 'tools':
          return toolsService
        case 'webServer':
          return withWebServer
            ? { register: route => { routes.push(route); return () => { route.disposed = true } } }
            : undefined
        case 'configEditor':
          return {
            edit: async (entry, updater) => {
              editorCalls.push({ entry, before: { ...editorState } })
              editorState = updater(editorState)
              return editorState
            },
          }
        case 'credentials':
          return withCredentials ? credentials : undefined
        case 'profileContext':
          return profileDir ? { dir: profileDir } : undefined
        case 'pluginManager':
          return { listBundles: async () => [], installBundle: async () => ({ application: 'success' }) }
        default:
          return undefined
      }
    },
  }
  return { ctx, effects, tools, routes, editorCalls, getEditorState: () => editorState, records }
}

function callRoute(route, method) {
  return new Promise((resolve, reject) => {
    const req = {
      method,
      on(event, fn) {
        if (event === 'end') queueMicrotask(() => fn())
      },
      destroy() {},
    }
    const res = {
      status: 0,
      writeHead(status) { this.status = status },
      end(payload) { resolve({ status: this.status, payload: JSON.parse(payload) }) },
    }
    Promise.resolve(route.handler(req, res)).catch(reject)
  })
}

function git(cwd, ...args) {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

function initRemoteRepo(root) {
  const bare = join(root, 'remote.git')
  const seed = join(root, 'seed')
  mkdirSync(seed, { recursive: true })
  git(seed, 'init', '-q', '-b', 'main')
  git(seed, 'config', 'user.name', 'test')
  git(seed, 'config', 'user.email', 'test@example.test')
  const manifest = {
    version: 2,
    config: {
      autoSync: true,
      everyDays: 7,
      repoUrl: 'https://git.example.test/owner/repo.git',
      syncSettings: false,
      syncPluginConfigs: false,
      syncSessions: true,
      snapshotKeep: 5,
      branch: 'main',
    },
    settingsFile: '',
    plugins: [],
  }
  writeFileSync(join(seed, 'sync-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  git(seed, 'add', '-A')
  git(seed, 'commit', '-q', '-m', 'seed')
  execFileSync('git', ['clone', '-q', '--bare', seed, bare], { stdio: 'ignore' })
  return bare.split('\\').join('/')
}

test('git-sync feature exports a dynamic Cordis module without Config or schemastery', async () => {
  const module = await import(`${indexUrl.href}?t=${Date.now()}`)
  assert.equal(module.name, gitSyncName)
  assert.deepEqual(module.inject, ['tools'])
  assert.equal(typeof module.apply, 'function')
  assert.equal('Config' in module, false)
  const source = readFileSync(join(featureDir, 'git-sync.js'), 'utf8')
  assert.doesNotMatch(source, /schemastery/)
  assert.doesNotMatch(source, /ctx\.timeout\(/)
  assert.doesNotMatch(source, /ctx\.timer\b/)
  assert.match(source, /startRepeatingChecks\(/)
  assert.match(source, /firstDelayMs\s*[:=]\s*(?:5000|5e3)/)
  assert.match(source, /checkIntervalMs\(/)
})

test('checkIntervalMs checks three times per configured day interval', () => {
  assert.equal(checkIntervalMs(1), 8 * 60 * 60 * 1000)
  assert.equal(checkIntervalMs(2), 16 * 60 * 60 * 1000)
  assert.equal(checkIntervalMs(3), 24 * 60 * 60 * 1000)
  assert.equal(checkIntervalMs(30), 10 * 24 * 60 * 60 * 1000)
  assert.equal(checkIntervalMs(0), 8 * 60 * 60 * 1000)
})

test('shouldRunEveryDays compares lastRunAt with the configured interval', () => {
  const now = new Date('2026-01-10T00:00:00.000Z')
  assert.equal(shouldRunEveryDays({}, 3, now), true)
  assert.equal(shouldRunEveryDays({ lastRunAt: '2026-01-08T00:00:00.000Z' }, 3, now), false)
  assert.equal(shouldRunEveryDays({ lastRunAt: '2026-01-07T00:00:00.000Z' }, 3, now), true)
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

test('normalizeConfig applies defaults and validates git fields', () => {
  assert.deepEqual(normalizeConfig(), DEFAULT_CONFIG)
  const normalized = normalizeConfig({
    autoSync: 1,
    everyDays: 3,
    repoUrl: '  https://git.example.test/owner/repo.git/  ',
    syncSettings: 0,
    syncPluginConfigs: 'yes',
    syncSessions: true,
    snapshotKeep: 12,
    branch: 'release/1.0',
    unrelatedFeatureToggle: true,
  })
  assert.equal(normalized.repoUrl, 'https://git.example.test/owner/repo.git')
  assert.equal(normalized.everyDays, 3)
  assert.equal(normalized.autoSync, true)
  assert.equal(normalized.syncSettings, false)
  assert.equal(normalized.syncPluginConfigs, true)
  assert.equal(normalized.snapshotKeep, 12)
  assert.equal(normalized.branch, 'release/1.0')
  assert.equal(normalized.unrelatedFeatureToggle, true)

  assert.equal(normalizeConfig({ everyDays: 99, snapshotKeep: 0 }).everyDays, DEFAULT_CONFIG.everyDays)
  assert.equal(normalizeConfig({ snapshotKeep: 0 }).snapshotKeep, DEFAULT_CONFIG.snapshotKeep)
  assert.throws(() => normalizeConfig({ repoUrl: 'http://git.example.test/o/r.git' }), ConfigError)
  assert.throws(() => normalizeConfig({ repoUrl: 'https://user:pass@git.example.test/o/r.git' }), ConfigError)
  assert.throws(() => normalizeConfig({ repoUrl: 'not-a-url' }), ConfigError)
  assert.throws(() => normalizeConfig({ branch: 'bad branch' }), ConfigError)
})

test('publicConfig never leaks outer feature fields', () => {
  const exposed = publicConfig({
    autoSync: true,
    everyDays: 4,
    repoUrl: 'https://git.example.test/o/r.git',
    enableChatFeature: true,
    enableOtherFeature: false,
    featureFlags: { a: 1 },
  })
  assert.deepEqual(Object.keys(exposed).sort(), [
    'autoSync', 'branch', 'everyDays', 'repoUrl', 'snapshotKeep',
    'syncPluginConfigs', 'syncSessions', 'syncSettings',
  ])
  assert.equal(exposed.enableChatFeature, undefined)
  assert.equal(exposed.featureFlags, undefined)
})

test('credential lookup keeps both current and legacy keys, and safeError redacts a dummy token', async () => {
  assert.equal(CREDENTIAL_KEY, 'dsh-git-sync/git-token')
  const records = new Map()
  const ctx = {
    get: service => service === 'credentials' ? {
      async readRecord(key) { return records.get(key) },
      async deleteRecord(key) { records.delete(key) },
      async modifyRecord(key, updater) { records.set(key, updater(records.get(key))) },
    } : undefined,
  }
  assert.equal(await getToken(ctx), '')
  await assert.rejects(() => setToken({ get: () => undefined }, 'dummy-secret'), /credential service is unavailable/)

  records.set('dsh-plugin-sync/git-token', { kind: 'grant', payload: { token: 'dummy-secret' } })
  assert.equal(await getToken(ctx), 'dummy-secret')
  assert.deepEqual(await setToken(ctx, 'dummy-secret'), { configured: true })
  assert.deepEqual(records.get(CREDENTIAL_KEY), { kind: 'api-key', key: 'dummy-secret' })
  records.delete('dsh-plugin-sync/git-token')
  assert.equal(await getToken(ctx), 'dummy-secret')

  const service = createService(ctx, {
    profileDir: tmpdir(),
    configRef: { current: { ...DEFAULT_CONFIG } },
    getToken,
    setToken,
    dshHome: '',
  })
  const errorText = service.safeError(new Error('fatal: auth failed for dummy-secret'), 'dummy-secret')
  assert.equal(errorText.includes('dummy-secret'), false)
  assert.match(errorText, /\[redacted\]/)

  assert.deepEqual(await setToken(ctx, ''), { configured: false })
  assert.equal(records.size, 0)
})

test('askpass helper preserves its temporary directory and environment contract', () => {
  const askPass = createAskPass('dummy-secret')
  try {
    assert.equal(askPass.env.DSH_GIT_SYNC_TOKEN, 'dummy-secret')
    assert.equal(askPass.env.GIT_TERMINAL_PROMPT, '0')
    assert.equal(askPass.env.GIT_ASKPASS.includes('dsh-git-sync-ask-'), true)
  } finally {
    askPass.cleanup()
  }
})

test('apply registers exactly five tools and nine original API routes, and disposers clean up', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-combo-kit-git-sync-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'home')
  try {
    const module = await import(`${indexUrl.href}?t=${Date.now()}`)
    const fake = createFakeCtx({ profileDir: join(root, 'profile'), fiberEntry: 'outer-entry' })
    try {
      module.apply(fake.ctx, { ...DEFAULT_CONFIG, autoSync: false })
      assert.deepEqual(fake.tools.map(tool => tool.name), [
        'plugin_sync_status',
        'plugin_sync_configure',
        'plugin_sync_set_token',
        'plugin_sync_now',
        'plugin_sync_restore',
      ])
      for (const tool of fake.tools) {
        assert.equal(typeof tool.execute, 'function')
        assert.equal(tool.parameters.type, 'object')
      }

      assert.deepEqual(fake.routes.map(route => route.path), [
        '/dsh-git-sync/api/status',
        '/dsh-git-sync/api/settings',
        '/dsh-git-sync/api/token',
        '/dsh-git-sync/api/test',
        '/dsh-git-sync/api/push',
        '/dsh-git-sync/api/pull',
        '/dsh-git-sync/api/snapshots',
        '/dsh-git-sync/api/snapshot/restore',
        '/dsh-git-sync/api/progress',
      ])
      const methods = ['GET', 'PUT', 'POST', 'POST', 'POST', 'POST', 'GET', 'POST', 'GET']
      for (let i = 0; i < fake.routes.length; i++) {
        const route = fake.routes[i]
        assert.equal(route.kind, 'exact')
        assert.equal(typeof route.handler, 'function')
        const wrongMethod = methods[i] === 'GET' ? 'POST' : 'GET'
        const rejected = await callRoute(route, wrongMethod)
        assert.equal(rejected.status, 405, `${route.path} must reject ${wrongMethod}`)
        const accepted = await callRoute(route, methods[i])
        assert.notEqual(accepted.status, 405, `${route.path} must accept ${methods[i]}`)
      }
      assert.equal(fake.effects.some(effect => typeof effect.dispose === 'function'), true)
    } finally {
      for (const effect of fake.effects) {
        if (typeof effect.dispose === 'function') effect.dispose()
      }
    }
    assert.equal(fake.routes.every(route => route.disposed === true), true)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('API registration is skipped when the optional webServer service is absent', () => {
  const ctx = { get: () => undefined }
  assert.doesNotThrow(() => registerApi(ctx, {}, async () => ''))
})

test('saveSettings merges git fields into the outer config and returns only public git fields', async () => {
  const fake = createFakeCtx({
    profileDir: tmpdir(),
    editorState: { enableChatFeature: true, autoSync: false, everyDays: 1 },
    fiberEntry: 'outer-entry',
  })
  const configRef = { current: { enableChatFeature: true, ...DEFAULT_CONFIG } }
  const service = createService(fake.ctx, {
    profileDir: tmpdir(),
    configRef,
    getToken: async () => '',
    setToken: async () => ({ configured: true }),
    dshHome: '',
  })
  const result = await service.saveSettings({ autoSync: true, everyDays: 5 })
  assert.equal(result.ok, true)
  assert.deepEqual(Object.keys(result.config).sort(), [
    'autoSync', 'branch', 'everyDays', 'repoUrl', 'snapshotKeep',
    'syncPluginConfigs', 'syncSessions', 'syncSettings',
  ])
  assert.equal(fake.editorCalls.length, 1)
  assert.equal(fake.editorCalls[0].entry, 'outer-entry')
  assert.equal(fake.getEditorState().enableChatFeature, true)
  assert.equal(fake.getEditorState().autoSync, true)
  assert.equal(fake.getEditorState().everyDays, 5)
  assert.equal(configRef.current.everyDays, 5)
})

test('configEditorFor works with entryHint when fiber.entry is unavailable', async () => {
  const fake = createFakeCtx({ profileDir: tmpdir(), editorState: { keepMe: true, ...DEFAULT_CONFIG } })
  const configRef = { current: { keepMe: true, ...DEFAULT_CONFIG } }
  const service = createService(fake.ctx, {
    profileDir: tmpdir(),
    configRef,
    getToken: async () => '',
    setToken: async () => ({ configured: true }),
    dshHome: '',
    entryHint: 'outer-loader-entry',
  })
  await service.saveSettings({ everyDays: 2 })
  assert.equal(fake.editorCalls[0].entry, 'outer-loader-entry')
  assert.equal(fake.getEditorState().keepMe, true)
})

test('pull applyConfig preserves outer fields in both editor state and memory configRef', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-combo-kit-pull-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'home')
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  })
  const profileDir = join(root, 'profile')
  mkdirSync(profileDir, { recursive: true })
  const remote = initRemoteRepo(root)
  const repoUrl = 'https://git.example.test/owner/repo.git'
  // Route the HTTPS test URL to the local bare repo without touching the network.
  const previousGitConfig = {
    GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT,
    GIT_CONFIG_KEY_0: process.env.GIT_CONFIG_KEY_0,
    GIT_CONFIG_VALUE_0: process.env.GIT_CONFIG_VALUE_0,
  }
  process.env.GIT_CONFIG_COUNT = '1'
  process.env.GIT_CONFIG_KEY_0 = `url.${remote}.insteadOf`
  process.env.GIT_CONFIG_VALUE_0 = repoUrl
  t.after(() => {
    for (const [key, value] of Object.entries(previousGitConfig)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const editorState = { enableChatFeature: true, enableOtherFeature: false, autoSync: false, everyDays: 1 }
  const configRef = {
    current: { ...editorState, repoUrl, syncSettings: false, syncPluginConfigs: false, syncSessions: false },
  }
  const fake = createFakeCtx({
    profileDir,
    editorState,
    fiberEntry: 'outer-entry',
    withCredentials: true,
  })
  fake.records.set(CREDENTIAL_KEY, { kind: 'api-key', key: 'dummy-secret' })
  const service = createService(fake.ctx, {
    profileDir,
    configRef,
    getToken,
    setToken,
    dshHome: join(root, 'home'),
  })
  const result = await service.pull({ confirm: true, force: true })
  assert.equal(result.ok, true)
  assert.equal(result.snapshot.name.length > 0, true)
  assert.equal(existsSync(join(snapshotDir(profileDir), result.snapshot.name)), true)
  assert.equal(existsSync(statePath(profileDir)), true)

  const updated = fake.getEditorState()
  assert.equal(updated.enableChatFeature, true)
  assert.equal(updated.enableOtherFeature, false)
  assert.equal(updated.autoSync, true)
  assert.equal(updated.everyDays, 7)
  assert.equal(updated.syncSessions, true)
  assert.equal(configRef.current.enableChatFeature, true)
  assert.equal(configRef.current.enableOtherFeature, false)
  assert.equal(configRef.current.everyDays, 7)
  assert.equal(publicConfig(configRef.current).enableChatFeature, undefined)
  assert.deepEqual(fake.editorCalls.map(call => call.entry), ['outer-entry'])
})

test('pluginVersion reads the outer dsh-combo-kit package.json', () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'dsh-combo-kit-version-'))
  try {
    writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ name: 'dsh-combo-kit', version: '9.8.7', type: 'module' }))
    writeFileSync(join(rootDir, 'git-sync.js'), readFileSync(join(featureDir, 'git-sync.js'), 'utf8'))
    const output = execFileSync(process.execPath, [
      '-e',
      `import(${JSON.stringify(pathToFileURL(join(rootDir, 'git-sync.js')).href)}).then(m => process.stdout.write(m.pluginVersion()))`,
    ], { encoding: 'utf8' })
    assert.equal(output, '9.8.7')
    const actual = existsSync(join(featureDir, 'package.json'))
      ? (JSON.parse(readFileSync(join(featureDir, 'package.json'), 'utf8')).version || 'unknown')
      : 'unknown'
    assert.equal(pluginVersion(), actual)
  } finally {
    rmSync(rootDir, { recursive: true, force: true })
  }
})

test('collectBackup and writeRepoDocs keep the manifest v2 and snapshot format', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-combo-kit-docs-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'home')
  try {
    const profileDir = join(root, 'profile')
    const destDir = join(root, 'dest')
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(join(root, 'home'), { recursive: true })
    writeFileSync(join(root, 'home', 'settings.yaml'), 'a: 1\n')
    writeFileSync(join(profileDir, 'sample.config.json'), '{"ok":true}\n')
    const config = { ...DEFAULT_CONFIG, autoSync: true, enableExtraToggle: true }
    const collected = collectBackup({ profileDir, config, destDir, dshHome: join(root, 'home') })
    assert.equal(collected.manifest.version, 2)
    assert.equal(collected.manifest.config.enableExtraToggle, undefined)
    assert.equal(existsSync(join(destDir, 'settings', 'settings.yaml')), true)
    assert.equal(existsSync(join(destDir, 'plugin-configs', 'sample.config.json')), true)
    const docs = writeRepoDocs({
      destDir,
      config,
      categories: collected.categories,
      plugins: collected.plugins,
      fileCount: collected.files.length,
    })
    assert.equal(existsSync(docs.readme), true)
    const history = JSON.parse(readFileSync(docs.history, 'utf8'))
    assert.equal(history.length, 1)
    assert.equal(history[0].direction, 'push')
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
})
