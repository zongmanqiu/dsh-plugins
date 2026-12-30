import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')

function loadInternals() {
  let registration
  const sandbox = {
    window: { __ModuleLoader__: { load(entry) { registration = entry } } },
    console,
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

const plain = value => JSON.parse(JSON.stringify(value))

test('projectLabel decodes upstream project keys and falls back cleanly', () => {
  const { projectLabel } = loadInternals()
  assert.equal(projectLabel('--E--tmp--AI.Agent--Extension--dsh-plugins--'), 'E--tmp--AI.Agent--Extension--dsh-plugins')
  assert.equal(projectLabel('--D--demo-workspace--'), 'D--demo-workspace')
  assert.equal(projectLabel('--D--~0041~0042--'), 'D--AB')
  assert.equal(projectLabel(''), '未记录项目')
  assert.equal(projectLabel('_no-cwd'), '未记录项目')
})

test('groupTrashRows groups entries by folder, newest first, with 未分组 last', () => {
  const { groupTrashRows } = loadInternals()
  const rows = [
    { id: '1', projectDir: '--B--project--', deletedAt: 100 },
    { id: '2', projectDir: '--A--project--', deletedAt: 300 },
    { id: '3', projectDir: '--B--project--', deletedAt: 200 },
    { id: '4', projectDir: '', deletedAt: 400 },
  ]
  const groups = groupTrashRows(rows)
  assert.deepEqual(plain(groups.map(group => group.label)), ['A--project', 'B--project', '未分组'])
  assert.deepEqual(plain(groups[1].rows.map(row => row.id)), ['3', '1'])
  assert.equal(groups[2].ungrouped, true)
  assert.deepEqual(plain(groupTrashRows(rows, 'time-desc')[0].rows.map(row => row.id)), ['4', '2', '3', '1'])
  assert.deepEqual(plain(groupTrashRows([])), [])
})

test('createBatchSelectionScene supports seed, toggle, Shift range, select all and partial failures', () => {
  const { createBatchSelectionScene } = loadInternals()
  const scene = createBatchSelectionScene()
  const visible = [
    { sessionId: 'a', title: 'A' },
    { sessionId: 'b', title: 'B' },
    { sessionId: 'c', title: 'C' },
  ]
  assert.equal(scene.get().selecting, false)
  scene.enter(visible[0])
  assert.equal(scene.get().selecting, true)
  assert.deepEqual(plain(scene.get().picks.map(item => item.sessionId)), ['a'])
  scene.toggle({ sessionId: 'c', title: 'C', shift: true }, visible)
  assert.deepEqual(plain(scene.get().picks.map(item => item.sessionId)), ['a', 'b', 'c'])
  scene.toggle({ sessionId: 'b', title: 'B' }, visible)
  assert.deepEqual(plain(scene.get().picks.map(item => item.sessionId)), ['a', 'c'])
  scene.clear()
  assert.deepEqual(plain(scene.get().picks), [])
  assert.equal(scene.get().selecting, true)
  scene.selectAll(visible)
  assert.deepEqual(plain(scene.get().picks.map(item => item.sessionId)), ['a', 'b', 'c'])
  scene.removeSuccesses(['a', 'c'])
  assert.deepEqual(plain(scene.get().picks.map(item => item.sessionId)), ['b'])
  scene.selectAll(visible)
  scene.shrinkToFailures(['c'])
  assert.deepEqual(plain(scene.get().picks.map(item => item.sessionId)), ['c'])
  scene.exit()
  assert.equal(scene.get().selecting, false)
  assert.deepEqual(plain(scene.get().picks), [])
})

test('session-delete server module loads without host-internal schemastery and reports live admission accurately', () => {
  const server = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'session-delete.js'), 'utf8')
  assert.doesNotMatch(server, /^import Schema from ["']@deepseek-ai\/schemastery["']/m)
  assert.match(server, /function loadSchemastery\(\)/)
  assert.match(server, /const Config = Schema \? configSchema\(true\) : undefined/)
  assert.match(server, /const result = plainConfig === null \? validatePlainConfig\(knownInput\) : plainConfig\["~standard"\]\.validate\(knownInput\)/)
  assert.match(server, /const groupIds = \[sessionId, \.\.\.kids\.map\(\(kid\) => kid\.sessionId\)\];\s*await assertNoLive\(deps\.host, groupIds\)/)
  assert.match(source, /applySessionDelete\('delete', ids, true\)/)
  assert.match(source, /会话仍有活动（运行中的对话、后台作业、定时任务或关联子会话）/i)
  assert.match(source, /setTimeout\(\(\) => controller\.abort\(\), 12000\)/)
  assert.match(source, /会话删除服务响应超时，请点刷新重试/)
})
