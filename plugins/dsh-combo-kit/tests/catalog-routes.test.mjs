import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as core from '../catalog-core.js'
import { CATALOG_API_BASE, createCatalogHandler, isSameOrigin } from '../plugin-catalog.js'

const SOURCE = 'https://awesome-dsh-plugin.com/plugins.json'
const RAW_CATALOG = [
  {
    name: 'dsh-combo-kit',
    owner: 'zongmanqiu',
    description: { zh: '综合套件' },
    install: 'dsh plugin --profile web add -w "https://example.com/dsh-combo-kit-1.1.0.tgz"',
    secret: 'never-export',
  },
]

function makeEnv() {
  const homeDir = mkdtempSync(join(tmpdir(), 'dsh-combo-kit-routes-'))
  const calls = []
  let failFetch = false
  const fetchJson = async (url) => {
    calls.push(url)
    if (failFetch) return { ok: false, status: 502, text: 'upstream down' }
    return { ok: true, status: 200, text: JSON.stringify(RAW_CATALOG) }
  }
  const list = createCatalogHandler({ core, fetchJson, homeDir, region: 'global' })
  return { homeDir, calls, fetchJson, list, setFailFetch: (v) => { failFetch = v } }
}

test('GET /list fetches, trims, caches and falls back to stale cache on failure', async () => {
  const env = makeEnv()
  try {
    assert.equal(CATALOG_API_BASE, '/dsh-combo-kit/api/catalog')
    const first = await env.list({ refresh: true })
    assert.equal(first.status, 200)
    assert.equal(first.body.rows.length, 1)
    assert.equal(first.body.rows[0].name, 'dsh-combo-kit')
    assert.equal(Object.hasOwn(first.body.rows[0], 'secret'), false)
    assert.equal(first.body.stale, false)
    assert.equal(first.body.region, 'global')
    assert.equal(first.body.source, SOURCE)
    assert.equal(first.body.categories.ui, 'UI 增强')
    assert.equal(env.calls.length, 1)

    const cached = await env.list({})
    assert.equal(cached.status, 200)
    assert.equal(cached.body.stale, false)
    assert.equal(env.calls.length, 1)

    env.setFailFetch(true)
    const stale = await env.list({ refresh: true })
    assert.equal(stale.status, 200)
    assert.equal(stale.body.stale, true)
    assert.equal(stale.body.rows.length, 1)
    assert.equal(typeof stale.body.error, 'string')
  } finally {
    rmSync(env.homeDir, { recursive: true, force: true })
  }
})

test('switching region does not reuse the previous region cache', async () => {
  const env = makeEnv()
  try {
    await env.list({})
    const listChina = createCatalogHandler({ core, fetchJson: env.fetchJson, homeDir: env.homeDir, region: 'china' })
    const other = await listChina({})
    assert.equal(other.body.region, 'china')
    assert.equal(other.body.source, core.CATALOG_REGIONS.china)
    assert.equal(env.calls.length, 2)
  } finally {
    rmSync(env.homeDir, { recursive: true, force: true })
  }
})

test('isSameOrigin accepts local same-origin requests and rejects cross-site', () => {
  assert.equal(isSameOrigin({ headers: { host: '127.0.0.1:15457', 'sec-fetch-site': 'same-origin' } }), true)
  assert.equal(isSameOrigin({ headers: { host: '127.0.0.1:15457', origin: 'http://127.0.0.1:15457' } }), true)
  assert.equal(isSameOrigin({ headers: { host: '127.0.0.1:15457', 'sec-fetch-site': 'cross-site' } }), false)
  assert.equal(isSameOrigin({ headers: { host: '127.0.0.1:15457', origin: 'https://evil.example' } }), false)
})

test('non-refresh reads never fetch over the network, even after TTL expires', async () => {
  const env = makeEnv()
  try {
    const first = await env.list({})
    assert.equal(first.status, 200)
    assert.equal(env.calls.length, 1)
    const later = createCatalogHandler({ core, fetchJson: env.fetchJson, homeDir: env.homeDir, region: 'global', now: () => Date.now() + 10 * 24 * 60 * 60 * 1000 })
    const cached = await later({})
    assert.equal(cached.body.stale, false)
    assert.equal(env.calls.length, 1, 'entering the market must not auto-refresh')
    const refreshed = await later({ refresh: true })
    assert.equal(refreshed.status, 200)
    assert.equal(env.calls.length, 2, 'only explicit refresh fetches')
  } finally {
    rmSync(env.homeDir, { recursive: true, force: true })
  }
})
