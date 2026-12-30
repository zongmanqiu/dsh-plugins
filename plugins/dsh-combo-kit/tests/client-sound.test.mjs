import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = readFileSync(join(pluginDir, 'client.js'), 'utf8')

function loadClient() {
  let registration
  const sandbox = {
    window: { __ModuleLoader__: { load(entry) { registration = entry } } },
    console,
  }
  vm.runInNewContext(source, sandbox)
  assert.ok(registration, 'client must register with __ModuleLoader__')
  const React = {
    createElement() {},
    useState(initial) { return [initial, () => {}] },
    useEffect() {},
    useRef(value) { return { current: value } },
    useSyncExternalStore(_subscribe, get) { return get() },
  }
  const exports = registration.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require(${id})`)
  })
  return { registration, exports }
}

const status = (overrides = {}) => ({
  running: false,
  pendingInteraction: undefined,
  completionUnread: false,
  completionFailed: false,
  ...overrides,
})
const pending = key => ({ key, kind: 'approval' })
const transitions = (state, snapshot) => {
  const { events, state: next } = loadClient().exports.__internals.computeSoundTransitions(state, snapshot instanceof Map ? snapshot : new Map(Object.entries(snapshot)))
  return {
    events: JSON.parse(JSON.stringify(events)),
    state: JSON.parse(JSON.stringify(next)),
  }
}

test('the first snapshot establishes a baseline without playing historical sounds', () => {
  const { events, state } = transitions(null, {
    s1: status({ pendingInteraction: pending('a1'), completionUnread: true, completionFailed: true }),
  })
  assert.deepEqual(events, [])
  assert.ok(state)
})

test('a new pending interaction plays attention once per distinct key', () => {
  let result = transitions(null, { s1: status() })
  result = transitions(result.state, { s1: status({ pendingInteraction: pending('a1') }) })
  assert.deepEqual(result.events, [{ kind: 'attention', sessionId: 's1' }])
  result = transitions(result.state, { s1: status({ pendingInteraction: pending('a1') }) })
  assert.deepEqual(result.events, [])
  result = transitions(result.state, { s1: status({ pendingInteraction: pending('a2') }) })
  assert.deepEqual(result.events, [{ kind: 'attention', sessionId: 's1' }])
  result = transitions(result.state, { s1: status() })
  assert.deepEqual(result.events, [])
  result = transitions(result.state, { s1: status({ pendingInteraction: pending('a1') }) })
  assert.deepEqual(result.events, [{ kind: 'attention', sessionId: 's1' }])
})

test('new unread completions play done and failures play only failed', () => {
  let result = transitions(null, { s1: status(), s2: status() })
  result = transitions(result.state, {
    s1: status({ completionUnread: true }),
    s2: status({ completionUnread: true, completionFailed: true }),
  })
  assert.deepEqual(result.events, [
    { kind: 'done', sessionId: 's1' },
    { kind: 'failed', sessionId: 's2' },
  ])
  result = transitions(result.state, {
    s1: status({ completionUnread: true }),
    s2: status({ completionUnread: true, completionFailed: true }),
  })
  assert.deepEqual(result.events, [])
  result = transitions(result.state, { s1: status(), s2: status() })
  assert.deepEqual(result.events, [])
  result = transitions(result.state, { s1: status({ completionUnread: true }), s2: status() })
  assert.deepEqual(result.events, [{ kind: 'done', sessionId: 's1' }])
})

test('when a session both needs attention and completes, only attention is emitted', () => {
  let result = transitions(null, { s1: status() })
  result = transitions(result.state, {
    s1: status({ pendingInteraction: pending('a1'), completionUnread: true }),
  })
  assert.deepEqual(result.events, [{ kind: 'attention', sessionId: 's1' }])
})

test('removed sessions drop their state instead of accumulating', () => {
  let result = transitions(null, { s1: status() })
  result = transitions(result.state, {})
  assert.deepEqual(Object.keys(result.state.sessions ?? {}), [])
})

test('the bundled auto-width stylesheet still reserves both gutters and the panel probe margin', () => {
  const { exports } = loadClient()
  const css = exports.__internals.autoWidthCss()
  assert.match(css, /--dsh-chat-content-width-resolved/)
  assert.match(css, /calc\(var\(--dsh-conversation-column-width, 0px\)\s*-\s*160px\)/)
  assert.match(css, /calc\(var\(--dsh-conversation-viewport-width, 0px\)\s*-\s*160px\s*-\s*var\(--dsh-chat-end-reserve, 0px\)\)/)
  assert.match(css, /-\s*48px\s*-\s*var\(--panel-clear, 40px\)/)
})

test('the client has only one module entry, the new identity, and no old restart entry points or external media', () => {
  assert.equal((source.match(/__ModuleLoader__\.load\(/g) ?? []).length, 1)
  assert.match(source, /id: 'dsh-combo-kit'/)
  assert.match(source, /const PLUGIN_ID = 'dsh-combo-kit'/)
  assert.doesNotMatch(source, /dsh-self-kit|DSH 自用增强|自用增强/)
  assert.doesNotMatch(source, /data-dsrn-titlebar-restart/)
  assert.match(source, /data-dsh-combo-kit-titlebar-restart/)
  assert.doesNotMatch(source, /new Notification\(/)
  assert.doesNotMatch(source, /setAppBadge|clearAppBadge/)
  assert.doesNotMatch(source, /\.(mp3|wav|ogg|m4a)\b/i)
  assert.doesNotMatch(source, /externalTargets|hostFallback|win-toast|focus-window/)
})

test('the client exposes one unified settings page, three sound previews and the core session-delete actions', () => {
  assert.equal((source.match(/ctx\.slots\.inject\('settings\.section'/g) ?? []).length, 1)
  assert.match(source, /'DSH 综合套件'/)
  assert.match(source, /移入回收站/)
  assert.match(source, /applySessionDelete\('delete', ids, true\)/)
  assert.match(source, /会话仍有活动（运行中的对话、后台作业、定时任务或关联子会话）/)

  assert.match(source, /showNotice\(\{ text: `\$\{prefix\}\$\{reason\}/)
  assert.match(source, /\/api\/dsh-session-delete-api/)
  assert.match(source, /x-dsh-session-delete-attachments/)
  assert.match(source, /session-menu/)
  assert.match(source, /sidebar\.panellist/)
  assert.match(source, /shell\.overlay/)
  assert.doesNotMatch(source, /sidebar\.footer\.action|conversation\.session\.header\.actions|settings\.general\.item/)
  assert.doesNotMatch(source, /restart_now|Command\('restart'\)|\/restart command/)
  assert.doesNotMatch(source, /仅关闭|等待重启|强制重启|restart-now\.config/)
  assert.match(source, /aria-haspopup', 'menu'/)
  assert.match(source, /'data-dsh-combo-kit-restart-menu'/)
  assert.match(source, /'刷新页面'/)
  assert.match(source, /'重启 DSH'/)
  assert.doesNotMatch(source, /热更新插件|刷新插件与界面/)
  assert.doesNotMatch(source, /enable(AutoWidth|Notify|Restart|SessionDelete|GitSync)/)
})

test('the settings page is terse, separated by dividers and has four Other notes instead of switches', () => {
  const start = source.indexOf('function createSettingsPage')
  assert.ok(start > 0)
  const promptIndex = source.indexOf("sectionTitle('提示音')", start)
  assert.ok(promptIndex > start)
  assert.ok(source.slice(start, promptIndex).includes("h('hr'"), 'a divider must appear above 提示音')
  for (const text of ['提示音', '试听', 'Git 同步', '其它', '自动最大宽度', '标题栏重启', '会话删除']) {
    assert.ok(source.includes(text), text)
  }
  assert.match(source, /const SOUND_VOLUME_RANGE = \{ min: 50, max: 200, default: 100 \}/)
  assert.match(source, /type: 'range'/)
  assert.match(source, /'总音量'/)
  for (const removed of [
    '一个设置页集中',
    '三个场景可分别选择',
    '后台任务产生',
    '后台任务以失败',
    '出现新的审批',
    'Git 同步随插件启用自动生效',
    '启用提示音',
    '启用 Git 同步',
    '启用标题栏重启',
    '启用会话删除',
    '启用自动最大宽度',
  ]) {
    assert.ok(!source.includes(removed), `removed comment/label still present: ${removed}`)
  }
  assert.match(source, /\$\{label\} · 已启用/)
  assert.match(source, /\['自动最大宽度', '标题栏重启', '会话删除', '精简插件市场'\]/)
  assert.doesNotMatch(source, /function ToggleRow|type: 'checkbox'.*自动最大宽度|watchValue\(/)
  assert.match(source, /SOUND_OPTIONS = \['off', 'soft', 'chime', 'bell', 'urgent'\]/)
})

test('session deletion restores multi-selection and folder grouping in the trash panel', () => {
  for (const text of [
    '多选',
    '退出多选',
    '全选可见',
    '恢复所选',
    '彻底删除所选',
    '未分组',
    'sidebar.session.row.leading',
    'sidebar.workspaces.session.row.action',
    '[data-row-key^="session:"]',
    'groupTrashRows',
    'projectLabel',
    'createBatchSelectionScene',
    "'/apply'",
  ]) {
    assert.ok(source.includes(text), text)
  }
  assert.match(source, /function groupTrashRows/)
  assert.match(source, /function createBatchSelectionScene/)
  assert.match(source, /function BatchBar/)
  assert.match(source, /function BatchPick/)
  assert.match(source, /function projectLabel/)
})

test('floating batch bar and undo notice follow DSH theme tokens in both themes', () => {
  assert.match(source, /surface: 'var\(--dsw-alias-bg-layer-2, #fff\)'/)
  assert.match(source, /primaryFill: 'var\(--dsw-alias-button-primary-fill, #141619\)'/)
  assert.match(source, /primaryText: 'var\(--dsw-alias-label-primary-foreground, #fff\)'/)
  assert.match(source, /elevation: 'var\(--dsw-elevation-prominent/)
  assert.doesNotMatch(source, /--dsw-alias-bg-elevated|#2a2a2e/)
  assert.doesNotMatch(source, /background: primary \? '#141619'/)
  assert.equal((source.match(/background: UI\.surface/g) ?? []).length, 4, 'batch bar, notice and both catalog/installed card lists use the themed surface')
})

test('all features start unconditionally when the client applies', () => {
  const applySource = source.slice(source.lastIndexOf('apply(ctx, config)'))
  for (const call of ['startNotifySound(ctx, cfg)', 'startAutoWidth()', 'startRestartTitlebar(() => sessionRef.current)', 'startSessionDelete(ctx)']) {
    assert.ok(applySource.includes(call), call)
  }
  assert.match(applySource, /startRestartTitlebar\(\(\) => sessionRef\.current\)/)
  assert.match(applySource, /conversation\.session\.header\.utilities/)
  assert.match(source, /REFRESH_MARKER_KEY = `\$\{PLUGIN_ID\}:refresh-session`/)
  assert.doesNotMatch(applySource, /watchValue/)
  assert.equal(source.includes('enableNotify'), false)
  assert.equal(source.includes('enableGitSync'), false)
  assert.equal(source.includes('enableAutoWidth'), false)
  assert.equal(source.includes('enableRestart'), false)
  assert.equal(source.includes('enableSessionDelete'), false)
})

test('sound cues use a raised base and total volume is clamped to 50%–200%', () => {
  const { exports } = loadClient()
  const { SOUND_CUES, SOUND_VOLUME_RANGE, soundVolumeMultiplier } = exports.__internals
  assert.equal(SOUND_VOLUME_RANGE.min, 50)
  assert.equal(SOUND_VOLUME_RANGE.max, 200)
  assert.equal(SOUND_VOLUME_RANGE.default, 100)
  for (const cue of Object.values(SOUND_CUES)) {
    assert.ok(cue.some(note => note.volume >= 0.15), 'base volume must be raised above the original 0.05–0.07')
  }
  assert.equal(soundVolumeMultiplier(100), 1)
  assert.equal(soundVolumeMultiplier(200), 2)
  assert.equal(soundVolumeMultiplier(50), 0.5)
  assert.equal(soundVolumeMultiplier(400), 2)
  assert.equal(soundVolumeMultiplier(10), 0.5)
  assert.equal(soundVolumeMultiplier('bad'), 1)
})
