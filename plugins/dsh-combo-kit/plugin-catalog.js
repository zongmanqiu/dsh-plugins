/**
 * Host half of the lightweight "精简插件市场" built into dsh-combo-kit.
 * Serves only the trimmed catalog and its cache. All package operations are
 * performed by the Client directly through the official `pluginManager`
 * Remote namespace — no CLI spawn, no pnpm shell, no mutation proxy here.
 * @module dsh-combo-kit/plugin-catalog
 */

import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import * as catalogCore from './catalog-core.js'

export const name = 'dsh-combo-kit-catalog'
export const CATALOG_API_BASE = '/dsh-combo-kit/api/catalog'
const FETCH_TIMEOUT_MS = 30_000

function normalizeProxyUrl(raw) {
  const text = String(raw ?? '').trim()
  if (text === '') return undefined
  let value = text
  if (text.includes('=')) {
    const parts = Object.fromEntries(text.split(';').map(entry => entry.split('=').map(part => part.trim())))
    value = parts.https || parts.http || ''
  }
  if (value === '') return undefined
  const url = /^[a-z]+:\/\//i.test(value) ? value : `http://${value}`
  try {
    const parsed = new URL(url)
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname || !parsed.port) return undefined
    return parsed.origin
  } catch {
    return undefined
  }
}

/** Read the active system proxy from the environment or Windows WinINET settings. */
export function detectSystemProxy(env = process.env, platform = process.platform, readWininet = readWininetProxy) {
  const direct = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy
  const fromEnv = normalizeProxyUrl(direct)
  if (fromEnv !== undefined) return fromEnv
  return platform === 'win32' ? normalizeProxyUrl(readWininet()) : undefined
}

function readWininetProxy() {
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
  try {
    const enabled = execFileSync('reg.exe', ['query', key, '/v', 'ProxyEnable'], { encoding: 'utf8', timeout: 2000 })
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(enabled)) return undefined
    const server = execFileSync('reg.exe', ['query', key, '/v', 'ProxyServer'], { encoding: 'utf8', timeout: 2000 })
    const match = server.match(/ProxyServer\s+REG_SZ\s+(.+)/i)
    return match === null ? undefined : normalizeProxyUrl(match[1])
  } catch {
    return undefined
  }
}

/** Load undici's ProxyAgent/fetch from the host installation; absent means degrade to direct fetch. */
function loadProxiedFetch(proxyUrl, env = process.env) {
  if (proxyUrl === undefined) return null
  const bases = []
  if (env.DSH_INSTALL_DIR) bases.push(join(env.DSH_INSTALL_DIR, 'package.json'))
  if (process.execPath) {
    bases.push(join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'package.json'))
  }
  for (const arg of process.argv) {
    const match = /^(.+[\\/]app\.asar[\\/]dsh)[\\/]/i.exec(String(arg))
    if (match) bases.push(join(match[1], 'package.json'))
  }
  for (const base of bases) try {
    const undici = createRequire(base)('undici')
    if (typeof undici.ProxyAgent !== 'function' || typeof undici.fetch !== 'function') continue
    const dispatcher = new undici.ProxyAgent(proxyUrl)
    return (url, init) => undici.fetch(url, { ...init, dispatcher })
  } catch {}
  return null
}

/** Catalog source fetch: honors the system proxy when available, degrades to direct fetch. */
export function createCatalogFetch(options = {}) {
  const env = options.env ?? process.env
  const proxyUrl = options.proxyUrl === undefined ? detectSystemProxy(env) : options.proxyUrl
  const proxiedFetch = options.proxiedFetch === undefined ? loadProxiedFetch(proxyUrl, env) : options.proxiedFetch
  const directFetch = options.directFetch ?? fetch
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS
  return async (url) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const init = { signal: controller.signal, headers: { accept: 'application/json' } }
    try {
      let response
      if (proxiedFetch) {
        try { response = await proxiedFetch(url, init) }
        catch (proxyError) {
          response = await directFetch(url, init)
        }
      } else {
        response = await directFetch(url, init)
      }
      return { ok: response.ok, status: response.status, text: await response.text() }
    } finally {
      clearTimeout(timer)
    }
  }
}

function readValue(value, fallback) {
  const current = value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value
  return current === undefined || current === null || current === '' ? fallback : current
}

function sameHost(originHeader, hostHeader) {
  try {
    const origin = new URL(originHeader)
    if (origin.protocol !== 'http:' && origin.protocol !== 'https:') return false
    return origin.host === String(hostHeader ?? '')
  } catch {
    return false
  }
}

/** Reject cross-site or unknown-origin requests to the local catalog API. */
export function isSameOrigin(request) {
  const headers = request?.headers ?? {}
  const site = headers['sec-fetch-site']
  if (site !== undefined && site !== null && site !== 'same-origin' && site !== 'none') return false
  const origin = headers['origin'] ?? headers.Origin
  if (origin !== undefined && origin !== null && !sameHost(origin, headers['host'] ?? headers.Host)) return false
  return true
}

function view(record, stale, region, error) {
  const body = {
    ok: true,
    rows: record.rows,
    categories: record.categories && Object.keys(record.categories).length > 0
      ? record.categories
      : catalogCore.extractCategories(null),
    source: record.source,
    region,
    fetchedAt: record.at,
    stale,
  }
  if (error) body.error = error
  return { status: 200, body }
}

/** Framework-free catalog handler so caching and fallback rules are testable. */
export function createCatalogHandler({ core, fetchJson, homeDir, region = core.DEFAULT_CATALOG_REGION, now = Date.now }) {
  const selected = core.validateCatalogRegion(region)
  const wanted = core.sourceUrlForRegion(selected)

  return async function list(query = {}) {
    const refresh = query.refresh === true || query.refresh === '1' || query.refresh === 1
    const file = core.cachePath(homeDir)
    const cached = core.readCache(file)
    const usableCache = cached !== null && cached.source === wanted
    if (!refresh && usableCache) {
      return view(cached, false, selected)
    }
    try {
      const fetched = await fetchJson(wanted)
      if (!fetched.ok) throw new Error(`catalog fetch failed: HTTP ${fetched.status}`)
      const parsed = JSON.parse(fetched.text)
      const record = {
        at: now(),
        source: wanted,
        stale: false,
        rows: core.trimCatalog(parsed),
        categories: core.extractCategories(parsed),
      }
      core.writeCacheAtomic(file, record)
      return view(record, false, selected)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      if (usableCache) {
        const stale = { ...cached, stale: true }
        core.writeCacheAtomic(file, stale)
        return view(stale, true, selected, detail)
      }
      return { status: 502, body: { ok: false, error: detail } }
    }
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}

/** Mount the single catalog list route on the Host web server. */
export function apply(ctx, config) {
  ctx.inject(['webServer'], (hostCtx) => {
    hostCtx.effect(() => {
      const list = createCatalogHandler({
        core: catalogCore,
        fetchJson: createCatalogFetch(),
        homeDir: process.env.DSH_HOME || join(homedir(), '.dsh'),
        region: readValue(config?.catalogRegion, catalogCore.DEFAULT_CATALOG_REGION),
      })
      const dispose = hostCtx.webServer.register({
        kind: 'exact',
        path: `${CATALOG_API_BASE}/list`,
        handler: async (req, res) => {
          if (!isSameOrigin(req)) { sendJson(res, 403, { ok: false, error: 'untrusted origin' }); return }
          if (req.method !== 'GET') {
            res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'GET' })
            res.end()
            return
          }
          try {
            const url = new URL(req.url ?? '/', 'http://localhost')
            const outcome = await list({ refresh: url.searchParams.get('refresh') })
            sendJson(res, outcome.status, outcome.body)
          } catch (error) {
            sendJson(res, error.status || 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
          }
        },
      })
      return () => { if (typeof dispose === 'function') dispose() }
    }, 'dsh-combo-kit: catalog api')
  })
}
