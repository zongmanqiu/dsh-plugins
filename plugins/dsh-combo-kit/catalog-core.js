/**
 * Pure logic for the lightweight plugin catalog built into dsh-combo-kit.
 * No network, no filesystem I/O beyond the small private cache file, and no
 * shell execution. Kept separate so every validation rule is unit-testable.
 * @module dsh-combo-kit/catalog-core
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const CATALOG_REGIONS = {
  global: 'https://awesome-dsh-plugin.com/plugins.json',
  china: 'https://unpkg.com/dsh-plugin-catalog@latest/plugins.json',
}
export const DEFAULT_CATALOG_REGION = 'global'
export const DEFAULT_CATALOG_URL = CATALOG_REGIONS.global
export const CATALOG_TTL_MS = 6 * 60 * 60 * 1000
export const ALLOWED_ACTIONS = ['install', 'update', 'enable', 'disable', 'uninstall']

const CATALOG_FIELDS = [
  'name', 'owner', 'url', 'description', 'category',
  'version', 'install', 'stars', 'downloads', 'screenshot', 'engines', 'added',
]
const SHELL_META = /[;&|`$<>\r\n\\()]/u
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[a-zA-Z0-9._-]+)?$/u
const GITHUB_SPEC = /^github:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:#[0-9a-fA-F]{7,40})?$/u
const TARBALL_SPEC = /^https:\/\/[^\s"'<>;&|`$]+?\.tgz(?:\?[^\s"'<>;&|`$]*)?$/u

/** Official catalog category labels, used when an older cached catalog has none. */
export const FALLBACK_CATEGORIES = {
  agi: 'AGI 架构探索', ui: 'UI 增强', usage: '用量与计费', theme: '主题与外观',
  model: '模型与账号接入', identity: '身份与通信', session: '会话与消息', memory: '记忆',
  tools: '工具与能力', wsl: 'WSL 与 Windows 互操作', browser: '浏览器与网页',
  vision: '视觉与多模态', voice: '语音与音频', docs: '文档与渲染', skill: '技能包',
  workflow: '工作流与自动化', git: 'Git 与代码评审', notify: '通知与集成',
  dev: '开发与运行时', security: '安全与权限', remote: '远程与移动端',
  market: '插件市场与管理', fun: '娱乐',
}

/** Validate a catalog source URL: HTTPS only, no credentials, bounded length. */
export function validateSourceUrl(value) {
  if (value === undefined || value === null || String(value).trim() === '') return DEFAULT_CATALOG_URL
  const text = String(value).trim()
  if (text.length > 2048) throw new Error('catalog URL is too long')
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    throw new Error('catalog URL is invalid')
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('catalog URL must be HTTPS without credentials')
  }
  return parsed.toString()
}

/** Narrow a user-facing region choice; no arbitrary URLs are accepted. */
export function validateCatalogRegion(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_CATALOG_REGION
  if (value !== 'global' && value !== 'china') throw new Error('catalog region must be "global" or "china"')
  return value
}

/** Resolve a region to its fixed, credential-free catalog URL. */
export function sourceUrlForRegion(region) {
  return validateSourceUrl(CATALOG_REGIONS[validateCatalogRegion(region)])
}

/** Keep only the small set of catalog fields the UI needs. */
export function trimCatalog(rows) {
  const list = Array.isArray(rows) ? rows : Array.isArray(rows?.plugins) ? rows.plugins : null
  if (!list) throw new Error('catalog must be an array')
  const out = []
  for (const row of list) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) continue
    const name = typeof row.name === 'string' && row.name.trim()
      ? row.name.trim()
      : typeof row.o === 'string' && typeof row.s === 'string' ? `${row.o}/${row.s}` : ''
    if (!name) continue
    const clean = { name }
    const spec = typeof row.install === 'string' ? normalizeInstallSpec(row.install) : null
    if (spec) clean.spec = spec
    for (const field of CATALOG_FIELDS) {
      if (field === 'name' || !Object.hasOwn(row, field)) continue
      const value = row[field]
      if (value === null || value === undefined) continue
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ||
          (field === 'description' && typeof value === 'object' && !Array.isArray(value)) ||
          (field === 'engines' && typeof value === 'object' && !Array.isArray(value))) {
        clean[field] = value
      }
    }
    out.push(clean)
  }
  return out
}

/** Extract zh/en category labels carried by the official catalog, if present. */
export function extractCategories(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.categories : null
  if (!source || typeof source !== 'object' || Array.isArray(source)) return { ...FALLBACK_CATEGORIES }
  const labels = {}
  for (const [key, value] of Object.entries(source)) {
    if (value && typeof value === 'object') {
      const label = typeof value.zh === 'string' && value.zh.trim() ? value.zh : typeof value.en === 'string' ? value.en : ''
      if (label) labels[key] = label
    } else if (typeof value === 'string' && value.trim()) {
      labels[key] = value
    }
  }
  return { ...FALLBACK_CATEGORIES, ...labels }
}

/** Extract a host-acceptable install spec from a catalog install command. */
export function normalizeInstallSpec(command) {
  if (typeof command !== 'string') return null
  const text = command.trim().replace(/"([^"\r\n]*)"/gu, '$1').replace(/'([^'\r\n]*)'/gu, '$1')
  if (!text || text.length > 1024 || SHELL_META.test(text) || text.includes('"') || text.includes("'")) return null
  const tokens = text.split(/\s+/u)
  const addIndex = tokens.indexOf('add')
  const candidate = (addIndex >= 0 ? tokens.slice(addIndex + 1) : tokens)
    .filter(token => !token.startsWith('-') && token !== 'dsh' && token !== 'plugin')
    .join(' ')
    .trim()
  if (!candidate || SHELL_META.test(candidate)) return null
  if (TARBALL_SPEC.test(candidate) || GITHUB_SPEC.test(candidate) || PACKAGE_NAME.test(candidate)) {
    return candidate
  }
  return null
}

function validateName(name) {
  if (typeof name !== 'string') throw new Error('plugin name is required')
  const clean = name.trim()
  if (!PACKAGE_NAME.test(clean) || clean.startsWith('.')) throw new Error('invalid plugin name')
  return clean
}

/** Validate one management action and return its normalized argument object. */
export function validateAction(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('action payload must be an object')
  }
  const action = String(payload.action ?? '')
  if (!ALLOWED_ACTIONS.includes(action)) throw new Error('unsupported action')
  if (action === 'install') {
    const spec = normalizeInstallSpec(payload.spec)
    if (!spec) throw new Error('invalid install spec')
    return { action, spec }
  }
  if (action === 'update') {
    const name = validateName(payload.name)
    const version = payload.version === undefined ? undefined : String(payload.version).trim()
    if (version !== undefined && (version.length > 64 || SHELL_META.test(version))) {
      throw new Error('invalid target version')
    }
    return version ? { action, name, version } : { action, name }
  }
  if (action === 'enable' || action === 'disable') {
    return { action, name: validateName(payload.name), enabled: action === 'enable' }
  }
  return { action, name: validateName(payload.name) }
}

/** Decide whether an installed row can be updated automatically. */
export function classifyUpdate(row) {
  const source = `${row?.source ?? ''} ${row?.install ?? ''}`
  if (/link:|github:|file:/iu.test(source) || (row?.update !== undefined && row.update !== 'registry')) {
    return { status: 'manual' }
  }
  const version = typeof row?.version === 'string' ? row.version : ''
  const latest = typeof row?.latest === 'string' ? row.latest : ''
  if (!version || !latest) return { status: 'manual' }
  return version === latest
    ? { status: 'current', version, latest }
    : { status: 'updatable', version, latest }
}

/** Private cache location under the Harness home. */
export function cachePath(homeDir) {
  return join(homeDir, 'dsh-combo-kit', 'catalog-cache.json')
}

/** Read a valid cache record, or null when absent/corrupt. */
export function readCache(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.rows) ||
        typeof parsed.at !== 'number' || typeof parsed.source !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

/** Write a cache record atomically so readers never see a partial file. */
export function writeCacheAtomic(file, record) {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`
  writeFileSync(temp, JSON.stringify(record), 'utf8')
  renameSync(temp, file)
}
