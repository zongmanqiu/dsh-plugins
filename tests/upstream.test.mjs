import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildIssue,
  downloadPackageTarball,
  findOpenIssue,
  latestPublishedVersion,
  notifyIssue,
} from '../scripts/lib/upstream.mjs'

function response(body, extra = {}) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    arrayBuffer: async () => body,
    ...extra,
  }
}

test('latestPublishedVersion uses the versions map, not dist-tags', () => {
  assert.equal(latestPublishedVersion({
    'dist-tags': { latest: '0.3.0-rc.5', next: '0.4.0-rc.1' },
    versions: { '0.3.0-rc.5': {}, '0.4.0-alpha.3': {}, '0.4.0-rc.1': {} },
  }), '0.4.0-rc.1')
})

test('findOpenIssue matches the version marker and skips pull requests', () => {
  const marker = '<!-- dsh-compat-version:0.4.0-rc.2 -->'
  const issues = [
    { number: 1, pull_request: {}, body: marker },
    { number: 2, body: 'other' },
    { number: 3, body: marker },
  ]
  assert.equal(findOpenIssue(issues, '0.4.0-rc.2').number, 3)
  assert.equal(findOpenIssue(issues, '0.5.0'), null)
})

test('buildIssue reports failing contract checks and their missing tokens', () => {
  const issue = buildIssue('0.4.0-rc.2', {
    checks: [
      { id: 'conversation-css', ok: false, missing: ['--dsh-chat-content-width-resolved'] },
      { id: 'tools-service', ok: false, missing: ['register(tool: ToolDefinition)'] },
      { id: 'width-handle', ok: true, missing: [] },
    ],
  })
  assert.match(issue.title, /0\.4\.0-rc\.2/)
  assert.match(issue.body, /conversation-css/)
  assert.match(issue.body, /--dsh-chat-content-width-resolved/)
  assert.match(issue.body, /tools-service/)
  assert.match(issue.body, /register\(tool: ToolDefinition\)/)
  assert.ok(issue.body.includes('<!-- dsh-compat-version:0.4.0-rc.2 -->'))
  assert.doesNotMatch(issue.body, /width-handle/)
})

test('notifyIssue creates an issue when none exists', async () => {
  const calls = []
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, init })
    if (init.method === 'POST') return response({ number: 42 })
    return response([])
  }
  const result = await notifyIssue({
    apiUrl: 'https://api.example.test',
    repo: 'owner/repo',
    token: 'secret-token',
    version: '0.5.0',
    contract: { checks: [{ id: 'tools-service', ok: false, missing: ['register(tool: ToolDefinition)'] }] },
    fetchImpl: fakeFetch,
  })
  assert.deepEqual(result, { action: 'created', number: 42 })
  assert.equal(calls.length, 2)
  assert.match(calls[0].url, /\/repos\/owner\/repo\/issues\?state=open/)
  assert.equal(calls[1].url, 'https://api.example.test/repos/owner/repo/issues')
  assert.equal(calls[1].init.method, 'POST')
  assert.equal(calls[1].init.headers.authorization, 'Bearer secret-token')
  const body = JSON.parse(calls[1].init.body)
  assert.match(body.title, /0\.5\.0/)
  assert.match(body.body, /tools-service/)
})

test('notifyIssue reuses an existing open issue for the same version', async () => {
  const calls = []
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, init })
    return response([{ number: 7, body: '<!-- dsh-compat-version:0.5.0 -->' }])
  }
  const result = await notifyIssue({
    apiUrl: 'https://api.example.test',
    repo: 'owner/repo',
    token: 'secret-token',
    version: '0.5.0',
    contract: { checks: [{ id: 'tools-service', ok: false, missing: ['register(tool: ToolDefinition)'] }] },
    fetchImpl: fakeFetch,
  })
  assert.deepEqual(result, { action: 'existing', number: 7 })
  assert.equal(calls.length, 1)
})

test('downloadPackageTarball resolves the tarball URL, writes it and extracts it', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'dsh-upstream-test-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const calls = []
  const tarCalls = []
  const fakeFetch = async (url) => {
    calls.push(url)
    if (url.includes('/0.5.0')) {
      return response({ name: '@deepseek-ai/dsh-tools', version: '0.5.0', dist: { tarball: 'https://registry.example.test/pkg.tgz' } })
    }
    return response(new TextEncoder().encode('fake-tarball').buffer)
  }
  const fakeTar = (args) => {
    tarCalls.push(args)
    const destination = args[args.indexOf('-C') + 1]
    mkdirSync(join(destination, 'package', 'src'), { recursive: true })
    writeFileSync(join(destination, 'package', 'src', 'index.ts'), 'tools: ToolsService', 'utf8')
  }
  const dir = await downloadPackageTarball('@deepseek-ai/dsh-tools', '0.5.0', join(scratch, 'tools'), {
    fetchImpl: fakeFetch,
    tar: fakeTar,
  })
  assert.equal(calls[0], 'https://registry.npmjs.org/@deepseek-ai%2Fdsh-tools/0.5.0')
  assert.equal(calls[1], 'https://registry.example.test/pkg.tgz')
  assert.equal(tarCalls.length, 1)
  assert.equal(readFileSync(join(dir, 'src', 'index.ts'), 'utf8'), 'tools: ToolsService')
})
