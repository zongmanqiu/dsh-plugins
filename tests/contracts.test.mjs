import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkHostContracts, checkVersionRequirement, CONTRACT_CHECKS } from '../scripts/lib/contracts.mjs'

const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugins')

function writeFixture(root, relative, content) {
  const file = join(root, relative)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content, 'utf8')
}

function completeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-contract-'))
  const dirs = {
    conversation: join(root, 'conversation'),
    chat: join(root, 'chat'),
    sessionPanel: join(root, 'session-panel'),
    tools: join(root, 'tools'),
  }
  writeFixture(dirs.conversation, 'src/client/skeleton/ConversationRoot.module.css',
    '--dsh-chat-content-width-resolved\n--dsh-conversation-column-width\n--dsh-conversation-viewport-width\n--dsh-chat-end-reserve\n')
  writeFixture(dirs.conversation, 'src/client/skeleton/ConversationContent.tsx',
    'data-conversation-content data-conversation-variant\n')
  writeFixture(dirs.conversation, 'src/client/skeleton/ConversationWidthControls.tsx',
    'data-width-handle\n')
  writeFixture(dirs.chat, 'src/client/chat/TurnNavigator.module.css',
    'width: max(0px, calc((100% - var(--dsh-chat-content-width, 100%)) / 2));\n@container (width < 74px) {\n  .frame {\n    display: none;\n  }\n}\n')
  writeFixture(dirs.sessionPanel, 'src/client/SessionPanel.tsx', 'data-session-panel-probe\n')
  writeFixture(dirs.sessionPanel, 'src/client/SessionPanel.module.css', '--dsh-session-panel-reserve-room\n')
  writeFixture(dirs.tools, 'src/index.ts', "tools: ToolsService\nsuper(ctx, 'tools')\nregister(tool: ToolDefinition): () => void\n")
  return { root, dirs }
}

test('complete host fixture satisfies every contract', (t) => {
  const { root, dirs } = completeFixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const result = checkHostContracts(dirs)
  assert.equal(result.ok, true)
  assert.equal(result.checks.length, CONTRACT_CHECKS.length)
  assert.deepEqual(result.checks.filter(check => !check.ok), [])
})

test('a missing CSS variable is reported with file and token', (t) => {
  const { root, dirs } = completeFixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFixture(dirs.conversation, 'src/client/skeleton/ConversationRoot.module.css', '--dsh-chat-content-width-resolved\n')
  const result = checkHostContracts(dirs)
  assert.equal(result.ok, false)
  const failed = result.checks.find(check => check.id === 'conversation-css')
  assert.equal(failed.ok, false)
  assert.deepEqual(failed.missing, ['--dsh-conversation-column-width', '--dsh-conversation-viewport-width', '--dsh-chat-end-reserve'])
})

test('a missing DOM hook is reported', (t) => {
  const { root, dirs } = completeFixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFixture(dirs.sessionPanel, 'src/client/SessionPanel.tsx', 'no probe here\n')
  const result = checkHostContracts(dirs)
  assert.equal(result.ok, false)
  assert.equal(result.checks.find(check => check.id === 'session-panel-dom').ok, false)
})

test('a changed turn navigator visibility threshold is reported', (t) => {
  const { root, dirs } = completeFixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFixture(dirs.chat, 'src/client/chat/TurnNavigator.module.css',
    'width: max(0px, calc((100% - var(--dsh-chat-content-width, 100%)) / 2));\n')
  const result = checkHostContracts(dirs)
  assert.equal(result.ok, false)
  const check = result.checks.find(item => item.id === 'turn-navigator')
  assert.equal(check.ok, false)
  assert.deepEqual(check.missing, ['@container (width < 74px)'])
})

test('the tools service marker and register signature are both required', (t) => {
  const { root, dirs } = completeFixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFixture(dirs.tools, 'src/index.ts', "tools: ToolsService\nsuper(ctx, 'tools')\n")
  const result = checkHostContracts(dirs)
  const tools = result.checks.find(check => check.id === 'tools-service')
  assert.equal(tools.ok, false)
  assert.deepEqual(tools.missing, ['register(tool: ToolDefinition)'])
})

test('a missing host file fails without throwing', (t) => {
  const { root, dirs } = completeFixture()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  rmSync(join(dirs.tools, 'src/index.ts'))
  const result = checkHostContracts(dirs)
  assert.equal(result.ok, false)
  assert.equal(result.checks.find(check => check.id === 'tools-service').ok, false)
  assert.match(result.checks.find(check => check.id === 'tools-service').error, /ENOENT|no such file/i)
})

test('version requirement must be a single lower bound with no upper limit', () => {
  assert.deepEqual(checkVersionRequirement({ engines: { dsh: '>=0.4.0-rc.1' } }, '0.4.0-rc.1'), [])
  assert.deepEqual(checkVersionRequirement({ engines: { dsh: '>=0.4.0-rc.1' } }, '0.4.1-rc.1'), [])
  assert.deepEqual(checkVersionRequirement({ engines: { dsh: '>=0.4.0-rc.1' } }, '0.5.0-alpha.1'), [])
  assert.deepEqual(checkVersionRequirement({ engines: { dsh: '>=0.4.0-rc.1' } }, '1.0.0'), [])

  for (const range of ['^0.4.0-rc.1', '~0.4.0-rc.1', '>=0.4.0-rc.1 <0.5.0-0', '>=0.4.0-rc.1 || >=0.5.0', '*', '', '>=0.4.0-rc.1, <0.5.0']) {
    assert.ok(checkVersionRequirement({ engines: { dsh: range } }, '0.4.0-rc.1').length > 0, range)
  }
  assert.equal(checkVersionRequirement({ name: 'p' }, '0.4.0-rc.1').length, 1)
  assert.equal(checkVersionRequirement({ name: 'p', engines: { node: '>=20' } }, '0.4.0-rc.1').length, 1)
  assert.equal(checkVersionRequirement({ engines: { dsh: 1 } }, '0.4.0-rc.1').length, 1)
  assert.ok(checkVersionRequirement({ engines: { dsh: '>=0.4.0-rc.1' } }, '0.3.9').length > 0)
  assert.ok(checkVersionRequirement({ engines: { dsh: '>=0.4.0' } }, '0.4.0-rc.1').length > 0)
})

test('DSH peer dependencies are rejected; unrelated peers are allowed', () => {
  const base = { engines: { dsh: '>=0.4.0-rc.1' } }
  assert.equal(checkVersionRequirement({ ...base, peerDependencies: { '@deepseek-ai/dsh': '0.4.0-rc.1' } }, '0.4.0-rc.1').length, 1)
  assert.equal(checkVersionRequirement({ ...base, peerDependencies: { '@deepseek-ai/dsh-tools': '0.4.0-rc.1' } }, '0.4.0-rc.1').length, 1)
  assert.equal(checkVersionRequirement({ ...base, peerDependencies: { '@deepseek-ai/cordis': '^4.0.0', 'some-other-plugin': '1.0.0' } }, '0.4.0-rc.1').length, 0)
})

test('both plugin manifests keep a lower bound that accepts future DSH versions', () => {
  for (const dir of ['dsh-chat-auto-width', 'dsh-git-sync']) {
    const manifest = JSON.parse(readFileSync(join(pluginRoot, dir, 'package.json'), 'utf8'))
    assert.equal(typeof manifest.engines?.dsh, 'string', dir)
    for (const runtime of ['0.4.0-rc.1', '0.4.0', '0.4.1-rc.1', '0.5.0-alpha.1', '1.0.0']) {
      assert.deepEqual(checkVersionRequirement(manifest, runtime), [], `${dir} @ ${runtime}`)
    }
  }
})

test('every plugin stays market-visible for the verified baseline and far-future DSH hosts', () => {
  const verified = JSON.parse(readFileSync(join(pluginRoot, '..', '.dsh-compat.json'), 'utf8')).verifiedDshVersion
  for (const dir of ['dsh-chat-auto-width', 'dsh-git-sync']) {
    const manifest = JSON.parse(readFileSync(join(pluginRoot, dir, 'package.json'), 'utf8'))
    for (const runtime of [verified, '99.0.0', '100.0.0-rc.1']) {
      assert.deepEqual(checkVersionRequirement(manifest, runtime), [], `${dir} must stay searchable on DSH ${runtime}`)
    }
  }
})

test('each plugin README and DETAIL document states the manifest minimum DSH version', () => {
  for (const dir of ['dsh-chat-auto-width', 'dsh-git-sync']) {
    const manifest = JSON.parse(readFileSync(join(pluginRoot, dir, 'package.json'), 'utf8'))
    const range = manifest.engines?.dsh
    assert.equal(typeof range, 'string', dir)
    for (const [label, file] of [['README', 'README.md'], ['DETAIL', 'docs/DETAIL.md']]) {
      const text = readFileSync(join(pluginRoot, dir, file), 'utf8')
      assert.ok(text.includes('DSH 版本要求'), `${dir} ${label} must state DSH 版本要求`)
      assert.ok(text.includes(range), `${dir} ${label} must include the declared range ${range}`)
    }
  }
})
