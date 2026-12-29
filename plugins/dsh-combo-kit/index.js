import * as restartFeature from './restart.js'
import * as gitSyncFeature from './git-sync.js'
import * as catalogFeature from './plugin-catalog.js'
import * as catalogCore from './catalog-core.js'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'


const SOUND_OPTIONS = ['off', 'soft', 'chime', 'bell', 'urgent']
const SOUND_VOLUME_RANGE = { min: 50, max: 200, default: 100 }
const SOUND_FIELDS = {
  notifySoundDone: 'chime',
  notifySoundFailed: 'urgent',
  notifySoundAttention: 'bell',
}
const GIT_FIELDS = [
  'autoSync',
  'everyDays',
  'repoUrl',
  'syncSettings',
  'syncPluginConfigs',
  'syncSessions',
  'snapshotKeep',
  'branch',
]

const DEFAULT_CONFIG = {
  ...SOUND_FIELDS,
  notifyVolume: SOUND_VOLUME_RANGE.default,
  catalogRegion: catalogCore.DEFAULT_CATALOG_REGION,
  autoSync: false,
  everyDays: 1,
  repoUrl: '',
  syncSettings: true,
  syncPluginConfigs: true,
  syncSessions: false,
  snapshotKeep: 10,
  branch: '',
}

/** Read either a plain value or a Host/Client volatile configuration reference. */
function readValue(value, fallback) {
  const current = value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value
  return current === undefined || current === null ? fallback : current
}

/** Validate a partial settings-page write. Only the total volume and three sound choices are writable here. */
function validateUiPatch(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('config patch must be an object')
  }
  const result = {}
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'notifyVolume') {
      if (!Number.isInteger(value) || value < SOUND_VOLUME_RANGE.min || value > SOUND_VOLUME_RANGE.max) {
        throw new Error(`notifyVolume must be an integer between ${SOUND_VOLUME_RANGE.min} and ${SOUND_VOLUME_RANGE.max}`)
      }
      result[key] = value
    } else if (Object.hasOwn(SOUND_FIELDS, key)) {
      if (typeof value !== 'string' || !SOUND_OPTIONS.includes(value)) {
        throw new Error(`${key} has an unsupported sound choice`)
      }
      result[key] = value
    } else if (key === 'catalogRegion') {
      result[key] = catalogCore.validateCatalogRegion(value)
    } else {
      throw new Error(`unsupported setting "${key}"`)
    }
  }
  return result
}

/** Pick only the git-sync fields for its embedded feature module. */
function extractGitConfig(config) {
  const result = {}
  for (const key of GIT_FIELDS) result[key] = readValue(config?.[key], DEFAULT_CONFIG[key])
  return result
}

function loadSchemastery() {
  const candidates = []
  if (process.env.DSH_PROFILE_DIR) candidates.push(join(process.env.DSH_PROFILE_DIR, 'package.json'))
  if (process.env.DSH_HOME) {
    candidates.push(join(process.env.DSH_HOME, 'profiles', process.env.DSH_PROFILE || 'desktop', 'package.json'))
  }
  const userHome = process.env.USERPROFILE || process.env.HOME
  if (userHome) candidates.push(join(userHome, '.dsh', 'profiles', 'desktop', 'package.json'))
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    try {
      return createRequire(candidate)('@deepseek-ai/schemastery')
    } catch {}
  }
  try {
    return createRequire(import.meta.url)('@deepseek-ai/schemastery')
  } catch {
    return null
  }
}

const Schema = loadSchemastery()

const soundField = Schema
  ? (name, description) => Schema.string().default(SOUND_FIELDS[name]).volatile().description(description)
  : () => undefined

const Config = Schema ? Schema.object({
  notifySoundDone: soundField('notifySoundDone', '任务完成提示音：off / soft / chime / bell / urgent（可在设置页选择并试听）'),
  notifySoundFailed: soundField('notifySoundFailed', '任务失败提示音：off / soft / chime / bell / urgent（可在设置页选择并试听）'),
  notifySoundAttention: soundField('notifySoundAttention', '需要你操作提示音：off / soft / chime / bell / urgent（可在设置页选择并试听）'),
  notifyVolume: Schema.number().default(SOUND_VOLUME_RANGE.default).volatile().description('提示音总音量：50–200（默认 100，试听与通知共用）'),
  catalogRegion: Schema.string().default(catalogCore.DEFAULT_CATALOG_REGION).volatile().description('精简插件市场的目录区域：global 或 china'),
  autoSync: Schema.boolean().role('switch').default(false).description('启用每 X 天自动同步（原 Git 同步行为）'),
  everyDays: Schema.number().default(1).description('自动同步间隔天数（1 至 30）'),
  repoUrl: Schema.string().default('').description('私有 Git 仓库 HTTPS 地址，不包含令牌'),
  syncSettings: Schema.boolean().role('switch').default(true).description('同步整个 settings.yaml'),
  syncPluginConfigs: Schema.boolean().role('switch').default(true).description('同步插件清单与独立配置文件'),
  syncSessions: Schema.boolean().role('switch').default(false).description('同步会话日志（按项目文件夹分类）'),
  snapshotKeep: Schema.number().default(10).description('本地快照保留份数（1 至 100）'),
  branch: Schema.string().default('').description('目标分支；留空使用远端默认分支'),
}) : undefined

/**
 * Mount and unmount internal host features from their volatile switches.
 * One serialized queue avoids disposing a feature while a previous mount is still resolving.
 * Features without an `enabled` predicate are always mounted.
 */
function createFeatureSupervisor({
  ctx,
  definitions,
  warn = (message, error) => console.warn(message, error),
}) {
  const states = new Map(definitions.map(definition => [definition.id, { fiber: null }]))
  let disposed = false
  let queue = Promise.resolve()

  const enqueue = (work) => {
    const run = queue.then(work, work)
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  const disposeFiber = async (id, fiber) => {
    if (!fiber || typeof fiber.dispose !== 'function') return
    try {
      await fiber.dispose()
    } catch (error) {
      warn(`dsh-combo-kit: feature "${id}" dispose failed`, error)
    }
  }

  const reconcile = async () => {
    if (disposed) return
    for (const definition of definitions) {
      if (disposed) break
      const state = states.get(definition.id)
      let wanted = true
      if (typeof definition.enabled === 'function') {
        try {
          wanted = Boolean(definition.enabled())
        } catch (error) {
          warn(`dsh-combo-kit: feature "${definition.id}" switch failed`, error)
        }
      }
      if (wanted && state.fiber === null) {
        let loaded
        try {
          loaded = await definition.load()
        } catch (error) {
          warn(`dsh-combo-kit: feature "${definition.id}" load failed`, error)
          continue
        }
        if (disposed) break
        if (typeof definition.enabled === 'function') {
          try {
            if (!definition.enabled()) continue
          } catch (error) {
            warn(`dsh-combo-kit: feature "${definition.id}" switch failed`, error)
            continue
          }
        }
        try {
          const fiber = await ctx.plugin(loaded.plugin, loaded.config)
          if (disposed) {
            await disposeFiber(definition.id, fiber)
            break
          }
          state.fiber = fiber
        } catch (error) {
          warn(`dsh-combo-kit: feature "${definition.id}" mount failed`, error)
        }
      } else if (!wanted && state.fiber !== null) {
        const fiber = state.fiber
        state.fiber = null
        await disposeFiber(definition.id, fiber)
      }
    }
  }

  const sync = () => {
    if (disposed) return Promise.resolve()
    return enqueue(reconcile)
  }

  const dispose = () => {
    if (disposed) return queue
    disposed = true
    return enqueue(async () => {
      for (const definition of definitions) {
        const state = states.get(definition.id)
        const fiber = state.fiber
        state.fiber = null
        await disposeFiber(definition.id, fiber)
      }
    })
  }

  return { sync, dispose }
}


const CONFIG_API_PATH = '/dsh-combo-kit/api/config'
const BODY_LIMIT = 64 * 1024

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}

async function readJson(req) {
  let text = ''
  for await (const chunk of req) {
    text += chunk.toString('utf8')
    if (text.length > BODY_LIMIT) throw Object.assign(new Error('request body too large'), { status: 413 })
  }
  if (!text.trim()) return {}
  try {
    const value = JSON.parse(text)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('body must be an object')
    return value
  } catch (error) {
    throw Object.assign(new Error(`invalid JSON body: ${error.message}`), { status: 400 })
  }
}

/** Validate and persist a UI settings patch while preserving every other field of the row. */
async function persistUiPatch({ editor, entry, patch }) {
  if (!entry) throw new Error('configuration entry is not active in this profile')
  if (!editor || typeof editor.edit !== 'function') throw new Error('configuration editor is unavailable in this profile')
  const saved = validateUiPatch(patch)
  if (Object.keys(saved).length === 0) throw new Error('no supported settings in patch')
  await editor.edit(entry, current => ({
    ...(current !== null && typeof current === 'object' && !Array.isArray(current) ? current : {}),
    ...saved,
  }))
  return saved
}

/** HTTP handler for the single settings page's immediate-save switches/dropdowns. */
async function handleConfigRequest(ctx, req, res) {
  if (req.method !== 'PUT') {
    res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'PUT', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
    return
  }
  try {
    const patch = await readJson(req)
    const saved = await persistUiPatch({
      editor: ctx.get?.('configEditor'),
      entry: ctx.fiber?.entry,
      patch,
    })
    sendJson(res, 200, { ok: true, saved })
  } catch (error) {
    sendJson(res, error.status || (error.message === 'configuration entry is not active in this profile' ? 409 : 500), {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** Register the settings page API on the Host web server when it is available. */
function registerSettingsApi(ctx) {
  ctx.inject(['webServer'], (hostCtx) => {
    hostCtx.effect(() => {
      const dispose = hostCtx.webServer.register({
        kind: 'exact',
        path: CONFIG_API_PATH,
        handler: (req, res) => handleConfigRequest(ctx, req, res),
      })
      return () => { if (typeof dispose === 'function') dispose() }
    }, 'dsh-combo-kit: config api')
  })
}

export { Config, DEFAULT_CONFIG, SOUND_OPTIONS, SOUND_VOLUME_RANGE, SOUND_FIELDS, GIT_FIELDS, readValue, validateUiPatch, extractGitConfig, createFeatureSupervisor, CONFIG_API_PATH, persistUiPatch, handleConfigRequest, registerSettingsApi };


export const name = 'dsh-combo-kit'

const SESSION_DELETE_CONFIG = {
  agent: {
    enabled: false,
    list: 'deny',
    preview: 'deny',
    trash: 'deny',
    restore: 'deny',
    purge: 'deny',
  },
}

export function apply(ctx, config) {
  const raw = config || {}
  registerSettingsApi(ctx)

  const warn = (message, error) => {
    try {
      const detail = error instanceof Error ? error.message : String(error)
      ctx.logger?.warn?.(`${message}: ${detail}`)
    } catch {}
  }

  // Mount Git synchronously so its /dsh-git-sync/api/* routes exist before the
  // immediately-loaded client opens the settings page (avoids transient 404).
  try {
    ctx.plugin(catalogFeature, { catalogRegion: readValue(raw.catalogRegion, catalogCore.DEFAULT_CATALOG_REGION) })
  } catch (error) {
    warn('dsh-combo-kit: feature "pluginCatalog" mount failed', error)
  }

  try {
    ctx.plugin(gitSyncFeature, extractGitConfig(raw))
  } catch (error) {
    warn('dsh-combo-kit: feature "gitSync" mount failed', error)
  }

  const supervisor = createFeatureSupervisor({
    ctx,
    warn,
    definitions: [
      {
        id: 'sessionDelete',
        load: async () => ({
          plugin: await import('./session-delete.js'),
          config: SESSION_DELETE_CONFIG,
        }),
      },
      {
        id: 'restart',
        load: async () => ({ plugin: restartFeature, config: undefined }),
      },
    ],
  })

  ctx.effect(() => {
    void supervisor.sync()
    return () => { void supervisor.dispose() }
  }, 'dsh-combo-kit: feature supervisor')
}
