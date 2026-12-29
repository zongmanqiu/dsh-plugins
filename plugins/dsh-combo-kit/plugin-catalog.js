/**
 * Host half of the lightweight "精简插件市场" built into dsh-combo-kit.
 * Serves only the trimmed catalog and its cache. All package operations are
 * performed by the Client directly through the official `pluginManager`
 * Remote namespace — no CLI spawn, no pnpm shell, no mutation proxy here.
 * @module dsh-combo-kit/plugin-catalog
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import * as catalogCore from './catalog-core.js'

export const name = 'dsh-combo-kit-catalog'
export const CATALOG_API_BASE = '/dsh-combo-kit/api/catalog'
const FETCH_TIMEOUT_MS = 30_000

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
    if (!refresh && usableCache && now() - cached.at < core.CATALOG_TTL_MS) {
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
        fetchJson: async (url) => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
          try {
            const res = await fetch(url, {
              signal: controller.signal,
              headers: { accept: 'application/json' },
            })
            return { ok: res.ok, status: res.status, text: await res.text() }
          } finally {
            clearTimeout(timer)
          }
        },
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
