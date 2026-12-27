import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export const DEFAULT_CONFIG = {
  autoSync: false,
  everyDays: 1,
  repoUrl: '',
  syncSettings: true,
  syncPluginConfigs: true,
  syncSessions: false,
  snapshotKeep: 10,
  branch: '',
}

export class ConfigError extends Error {}

export function normalizeConfig(raw = {}) {
  const config = { ...DEFAULT_CONFIG, ...(raw && typeof raw === 'object' ? raw : {}) }
  const value = typeof config.repoUrl === 'string' ? config.repoUrl.trim() : ''
  if (value) {
    let url
    try {
      url = new URL(value)
    } catch {
      throw new ConfigError('repoUrl must be a valid HTTPS URL')
    }
    if (url.protocol !== 'https:') throw new ConfigError('repoUrl must use https')
    if (url.username || url.password) throw new ConfigError('repoUrl must not embed credentials')
    config.repoUrl = url.toString().replace(/\/$/, '')
  } else {
    config.repoUrl = ''
  }
  const everyDays = Number(config.everyDays)
  config.everyDays = Number.isInteger(everyDays) && everyDays >= 1 && everyDays <= 30
    ? everyDays
    : DEFAULT_CONFIG.everyDays
  if (typeof config.branch !== 'string' || (config.branch && !/^[A-Za-z0-9._/-]{1,120}$/.test(config.branch))) {
    throw new ConfigError('branch contains invalid characters')
  }
  const keep = Number(config.snapshotKeep)
  config.snapshotKeep = Number.isInteger(keep) && keep >= 1 && keep <= 100 ? keep : DEFAULT_CONFIG.snapshotKeep
  for (const field of ['autoSync', 'syncSettings', 'syncPluginConfigs', 'syncSessions']) {
    config[field] = Boolean(config[field])
  }
  return config
}

export function publicConfig(config) {
  const {
    autoSync, everyDays, repoUrl, syncSettings, syncPluginConfigs, syncSessions, snapshotKeep, branch,
  } = normalizeConfig(config)
  return {
    autoSync, everyDays, repoUrl, syncSettings, syncPluginConfigs, syncSessions, snapshotKeep, branch,
  }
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

export const Config = Schema ? Schema.object({
  autoSync: Schema.boolean().role('switch').default(false).description('启用每 X 天自动同步（运行期间每 X/3 天检查一次）'),
  everyDays: Schema.number().default(1).description('自动同步间隔天数（1 至 30）；运行期间按该间隔的 1/3 检查'),
  repoUrl: Schema.string().description('私有 Git 仓库 HTTPS 地址，不包含令牌'),
  syncSettings: Schema.boolean().role('switch').default(true).description('同步整个 settings.yaml'),
  syncPluginConfigs: Schema.boolean().role('switch').default(true).description('同步插件清单与独立配置文件'),
  syncSessions: Schema.boolean().role('switch').default(false).description('同步会话日志（按项目文件夹分类）'),
}) : undefined
