import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { handleConfigRequest, persistUiPatch } from '../index.js'

function makeRequest(method, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')])
  req.method = method
  return req
}

function makeResponse() {
  const result = { status: 0, headers: null, body: '' }
  return {
    writeHead(status, headers) { result.status = status; result.headers = headers },
    end(text) { result.body = String(text) },
    result,
  }
}

test('persistUiPatch merges only whitelisted settings and keeps the rest', async () => {
  const calls = []
  const editor = {
    async edit(entry, change) {
      calls.push({ entry, next: change({ autoSync: true, repoUrl: 'https://example.invalid/r.git' }) })
    },
  }
  const cleaned = await persistUiPatch({
    editor,
    entry: { id: 'include:dsh-combo-kit' },
    patch: { notifySoundDone: 'soft', notifyVolume: 150 },
  })
  assert.deepEqual(cleaned, { notifySoundDone: 'soft', notifyVolume: 150 })
  assert.deepEqual(calls[0].next, {
    autoSync: true,
    repoUrl: 'https://example.invalid/r.git',
    notifySoundDone: 'soft',
    notifyVolume: 150,
  })
})

test('persistUiPatch refuses missing entry, missing editor and invalid patches', async () => {
  await assert.rejects(() => persistUiPatch({ editor: { edit() {} }, entry: undefined, patch: { notifyVolume: 100 } }), /entry|active/i)
  await assert.rejects(() => persistUiPatch({ editor: undefined, entry: {}, patch: { notifyVolume: 100 } }), /editor/i)
  await assert.rejects(() => persistUiPatch({ editor: { edit() {} }, entry: {}, patch: { repoUrl: 'x' } }), /unsupported/i)
  for (const key of ['enableAutoWidth', 'enableRestart', 'enableSessionDelete', 'enableNotify', 'enableGitSync']) {
    await assert.rejects(() => persistUiPatch({ editor: { edit() {} }, entry: {}, patch: { [key]: false } }), /unsupported/i, key)
  }
  await assert.rejects(() => persistUiPatch({ editor: { edit() {} }, entry: {}, patch: { notifyVolume: 400 } }), /notifyVolume/i)
  await assert.rejects(() => persistUiPatch({ editor: { edit() {} }, entry: {}, patch: {} }), /no supported|empty|at least/i)
})

test('the config route handles missing editor and wrong method with JSON errors', async () => {
  const ctx = {
    fiber: { entry: { id: 'include:dsh-combo-kit' } },
    get() { return undefined },
  }
  const response = makeResponse()
  await handleConfigRequest(ctx, makeRequest('PUT', { notifyVolume: 100 }), response)
  assert.equal(response.result.status, 500)
  assert.equal(JSON.parse(response.result.body).ok, false)
  assert.match(JSON.parse(response.result.body).error, /editor/i)

  const wrong = makeResponse()
  await handleConfigRequest(ctx, makeRequest('GET'), wrong)
  assert.equal(wrong.result.status, 405)
})

test('the config route merges a valid UI patch through the config editor', async () => {
  let changed
  const ctx = {
    fiber: { entry: { id: 'include:dsh-combo-kit' } },
    get(name) {
      if (name !== 'configEditor') return undefined
      return {
        async edit(entry, change) {
          changed = change({ autoSync: true })
          return entry
        },
      }
    },
  }
  const response = makeResponse()
  await handleConfigRequest(ctx, makeRequest('PUT', { notifySoundFailed: 'urgent', notifyVolume: 200 }), response)
  assert.equal(response.result.status, 200)
  assert.deepEqual(JSON.parse(response.result.body), { ok: true, saved: { notifySoundFailed: 'urgent', notifyVolume: 200 } })
  assert.deepEqual(changed, { autoSync: true, notifySoundFailed: 'urgent', notifyVolume: 200 })
})
