import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkHostContracts, checkVersionGate, CONTRACT_CHECKS } from '../scripts/lib/contracts.mjs'

function writeFixture(root, relative, content) {
  const file = join(root, relative)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content, 'utf8')
}

function completeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-contract-'))
  const dirs = {
    conversation: join(root, 'conversation'),
    sessionPanel: join(root, 'session-panel'),
    tools: join(root, 'tools'),
  }
  writeFixture(dirs.conversation, 'src/client/skeleton/ConversationRoot.module.css',
    '--dsh-chat-content-width-resolved\n--dsh-conversation-column-width\n--dsh-conversation-viewport-width\n--dsh-chat-end-reserve\n')
  writeFixture(dirs.conversation, 'src/client/skeleton/ConversationContent.tsx',
    'data-conversation-content data-conversation-variant\n')
  writeFixture(dirs.conversation, 'src/client/skeleton/ConversationWidthControls.tsx',
    'data-width-handle\n')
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

test('version gates reject engines.dsh and DSH peer dependencies', () => {
  assert.deepEqual(checkVersionGate({ name: 'p', version: '1.0.0' }), [])
  assert.deepEqual(checkVersionGate({ name: 'p', engines: { node: '>=20' } }), [])
  assert.equal(checkVersionGate({ engines: { dsh: '^0.4.0-rc.1' } }).length, 1)
  assert.equal(checkVersionGate({ engines: { dsh: '*' } }).length, 1)
  assert.equal(checkVersionGate({ peerDependencies: { '@deepseek-ai/dsh': '0.4.0-rc.1' } }).length, 1)
  assert.equal(checkVersionGate({ peerDependencies: { '@deepseek-ai/dsh-tools': '0.4.0-rc.1' } }).length, 1)
  assert.equal(checkVersionGate({ peerDependencies: { 'some-other-plugin': '1.0.0' } }).length, 0)
})
