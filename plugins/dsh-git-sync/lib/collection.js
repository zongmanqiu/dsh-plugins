import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { scanSecrets } from './filter.js'
import { publicConfig } from './config.js'
import { discoverPlugins, resolveDshHome } from './profile.js'

const PROFILE_FILES = ['package.json', 'cordis.patch.yml', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']

export function settingsSourceName(dshHome) {
  if (!dshHome) return ''
  for (const name of ['settings.yaml', 'settings.yaml.imported']) {
    const full = join(dshHome, name)
    if (existsSync(full) && statSync(full).isFile()) return name
  }
  return ''
}

export function pluginVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  } catch {
    return 'unknown'
  }
}

export function collectBackup({ profileDir, config, destDir, dshHome = resolveDshHome() }) {
  const files = []
  const categories = {
    settings: { files: 0, bytes: 0 },
    profile: { files: 0, bytes: 0 },
    pluginConfigs: { files: 0, bytes: 0 },
    sessions: { files: 0, bytes: 0 },
    manifest: { files: 0, bytes: 0 },
  }
  const add = (source, rel) => {
    if (!existsSync(source) || !statSync(source).isFile()) return
    const dest = join(destDir, rel)
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(source, dest)
    const normalized = rel.split(sep).join('/')
    const category = normalized.includes('/') ? normalized.split('/')[0] : 'manifest'
    if (categories[category]) {
      categories[category].files++
      categories[category].bytes += statSync(source).size
    }
    files.push({ full: dest, rel: normalized })
  }

  const settingsFile = config.syncSettings && dshHome ? settingsSourceName(dshHome) : ''
  if (settingsFile) {
    add(join(dshHome, settingsFile), 'settings/settings.yaml')
  }
  if (config.syncPluginConfigs) {
    for (const name of PROFILE_FILES) add(join(profileDir, name), `profile/${name}`)
    if (existsSync(profileDir)) {
      for (const entry of readdirSync(profileDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue
        if (!entry.name.endsWith('.config.json') && !entry.name.endsWith('.last.json')) continue
        if (entry.name.startsWith('desktop-next.')) continue
        add(join(profileDir, entry.name), `plugin-configs/${entry.name}`)
      }
    }
  }
  const plugins = discoverPlugins(profileDir, config)
  if (config.syncSessions && dshHome) {
    const sessionsRoot = join(dshHome, 'sessions')
    if (existsSync(sessionsRoot)) {
      const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name)
          if (entry.isDirectory()) {
            if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.sessions-trash') continue
            walk(full)
          } else if (entry.isFile() && entry.name !== 'session.lock' && !entry.name.includes('.conflict-') && statSync(full).size <= 100 * 1024 * 1024) {
            const rel = relative(sessionsRoot, full)
            if (rel && !rel.startsWith('..')) {
              add(full, `sessions/${rel.split(sep).join('/')}`)
            }
          }
        }
      }
      walk(sessionsRoot)
    }
  }

  const manifest = {
    version: 2,
    config: publicConfig(config),
    settingsFile,
    plugins: plugins.map(({ name, spec, version }) => ({ name, spec, version })),
  }
  const manifestPath = join(destDir, 'sync-manifest.json')
  mkdirSync(destDir, { recursive: true })
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  categories.manifest.files++
  categories.manifest.bytes += statSync(manifestPath).size
  files.push({ full: manifestPath, rel: 'sync-manifest.json' })
  return { files, plugins, manifest, categories }
}

export function writeRepoDocs({ destDir, config, categories, plugins, fileCount, warnings = [] }) {
  const version = pluginVersion()
  const readme = [
    '# DSH Git 仓库同步备份',
    '',
    `本仓库由 \`dsh-git-sync\` v${version} 自动维护，用于备份 DeepSeek Harness 的设置、插件清单与可选会话。`,
    '',
    '## 工具与同步方式',
    '',
    `- 工具：DSH 插件 \`dsh-git-sync\` v${version}`,
    `- 设置入口：DSH 设置页「Git仓库同步」`,
    `- 自动同步：${config.autoSync ? `开启，DSH 运行期间每 ${config.everyDays}/3 天检查一次，距上次同步满 ${config.everyDays} 天自动推送` : '关闭（仅手动推送）'}`,
    `- 手动操作：「测试连接」「立即推送」「覆盖本地」；覆盖前自动创建本地快照，按清单自动安装插件`,
    `- 仓库地址：${config.repoUrl}`,
    '',
    '## 仓库内容',
    '',
    '- `settings/settings.yaml`：DSH 全局设置（取自 `settings.yaml` 或 `settings.yaml.imported`）',
    '- `profile/`：profile 清单与组合配置',
    '- `plugin-configs/`：插件独立配置文件',
    '- `sync-manifest.json`：插件名称、安装来源与版本清单（不含令牌与插件源码）',
    '- `sessions/`：会话日志（仅在开启会话同步时存在）',
    '- `sync-history.json`：同步历史（每次同步时间、分类文件数与体积）',
    '',
    '## 同步历史',
    '',
    '见 [sync-history.json](sync-history.json)，按时间记录每次推送的分类统计，不包含逐文件明细。',
    '',
    '## 恢复',
    '',
    '在新设备安装 `dsh-git-sync`，填入本仓库地址与私有仓库令牌，在设置页点「覆盖本地」即可恢复设置并按清单安装插件。',
    '',
    '> 请保持本仓库为私有，避免隐私与密钥泄露。',
    '',
  ].join('\n')
  writeFileSync(join(destDir, 'README.md'), readme, 'utf8')

  const historyPath = join(destDir, 'sync-history.json')
  let history = []
  if (existsSync(historyPath)) {
    try {
      const parsed = JSON.parse(readFileSync(historyPath, 'utf8'))
      if (Array.isArray(parsed)) history = parsed
    } catch {}
  }
  history.push({
    at: new Date().toISOString(),
    pluginVersion: version,
    direction: 'push',
    files: fileCount,
    plugins: plugins.length,
    categories,
    warnings,
  })
  history = history.slice(-100)
  writeFileSync(historyPath, JSON.stringify(history, null, 2) + '\n', 'utf8')
  return { readme: join(destDir, 'README.md'), history: historyPath, entries: history.length }
}

export function checkBackupSecrets() {
  return []
}

export function backupSecretWarnings(files) {
  return scanSecrets(files).map(hit => `${hit.path} (${hit.rule})`)
}

function readBackupBytes(destDir, rel, fallbackPath) {
  try {
    return execFileSync('git', ['show', `HEAD:${rel}`], {
      cwd: destDir,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return readFileSync(fallbackPath)
  }
}

function writeAtomic(dest, bytes) {
  const temp = `${dest}.tmp`
  writeFileSync(temp, bytes)
  renameSync(temp, dest)
}

export function installSpecFor(entry) {
  const name = String(entry?.name || '').trim()
  const raw = String(entry?.spec || '').trim()
  if (!raw) return name
  if (/^(github:|git\+|file:|link:|https?:)/.test(raw) || raw.includes('#') || raw.endsWith('.git')) return raw
  if (name && (raw !== name || /^[~^]?\d+\.\d+\.\d+/.test(raw))) return `${name}@${raw}`
  return raw
}

function writeIfChanged(dest, bytes) {
  if (existsSync(dest) && Buffer.compare(readFileSync(dest), bytes) === 0) return false
  mkdirSync(dirname(dest), { recursive: true })
  const temp = `${dest}.tmp`
  writeFileSync(temp, bytes)
  renameSync(temp, dest)
  return true
}

export async function restoreBackup({
  profileDir, destDir, config, token, applyConfig, installBundle,
  dshHome = resolveDshHome(), localPlugins = [], currentConfig = null, onProgress,
}) {
  const manifestPath = join(destDir, 'sync-manifest.json')
  if (!existsSync(manifestPath)) throw new Error('sync-manifest.json not found in remote repository')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (manifest.version !== 2 || !manifest.config || !Array.isArray(manifest.plugins)) {
    throw new Error('unsupported sync-manifest.json format')
  }
  const restored = publicConfig(manifest.config)
  if (applyConfig && (!currentConfig || JSON.stringify(restored) !== JSON.stringify(publicConfig(currentConfig)))) {
    await applyConfig(restored)
  }
  onProgress?.('正在恢复设置', 0, 0)
  let restoredSettings = false
  const settingsSource = join(destDir, 'settings', 'settings.yaml')
  if (config.syncSettings && dshHome && existsSync(settingsSource)) {
    const settingsName = /^[A-Za-z0-9._-]+$/.test(manifest.settingsFile || '') ? manifest.settingsFile : 'settings.yaml'
    restoredSettings = writeIfChanged(
      join(dshHome, settingsName),
      readBackupBytes(destDir, 'settings/settings.yaml', settingsSource),
    )
  }
  const configDir = join(destDir, 'plugin-configs')
  const restoredConfigFiles = []
  if (config.syncPluginConfigs && existsSync(configDir)) {
    for (const entry of readdirSync(configDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const rel = `plugin-configs/${entry.name}`
      if (writeIfChanged(join(profileDir, entry.name), readBackupBytes(destDir, rel, join(configDir, entry.name)))) {
        restoredConfigFiles.push(entry.name)
      }
    }
  }
  let restoredSessions = 0
  const sessionsSource = join(destDir, 'sessions')
  if (config.syncSessions && dshHome && existsSync(sessionsSource)) {
    const targetRoot = join(dshHome, 'sessions')
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === '.sessions-trash') continue
          walk(full)
        } else if (entry.isFile() && entry.name !== 'session.lock' && !entry.name.includes('.conflict-')) {
          const rel = relative(sessionsSource, full)
          if (!rel || rel.startsWith('..')) continue
          if (writeIfChanged(join(targetRoot, rel), readFileSync(full))) restoredSessions++
        }
      }
    }
    walk(sessionsSource)
  }
  const plugins = []
  const localByName = new Map(localPlugins.map(p => [p.name, p]))
  const total = manifest.plugins.length
  for (let index = 0; index < total; index++) {
    const entry = manifest.plugins[index]
    if (!entry || typeof entry.name !== 'string' || typeof entry.spec !== 'string') continue
    const spec = installSpecFor(entry)
    const local = localByName.get(entry.name)
    const sameVersion = local && entry.version && local.version === entry.version
    const sameSpec = local && !entry.version && (local.spec === entry.spec || local.source === entry.spec)
    if (sameVersion || sameSpec) {
      plugins.push({ name: entry.name, spec, ok: true, skipped: true })
      onProgress?.(`跳过已安装 ${entry.name}`, index + 1, total)
      continue
    }
    onProgress?.(`安装 ${entry.name}`, index + 1, total)
    try {
      const result = installBundle ? await installBundle(spec) : undefined
      const failed = result && (result.application === 'failed' || result.error)
      const errorText = failed
        ? (result.error?.message || (typeof result.error === 'string' ? result.error : 'install failed'))
        : ''
      plugins.push({
        name: entry.name,
        spec,
        ok: !failed,
        application: result?.application,
        error: errorText ? (token ? errorText.split(token).join('[redacted]').slice(0, 300) : errorText.slice(0, 300)) : '',
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      plugins.push({ name: entry.name, spec, ok: false, error: token ? message.split(token).join('[redacted]').slice(0, 300) : message.slice(0, 300) })
    }
  }
  return {
    ok: true,
    restoredConfig: publicConfig(manifest.config),
    restoredSettings,
    restoredConfigFiles,
    restoredSessions,
    plugins,
    installedPlugins: plugins.filter(p => p.ok && !p.skipped).length,
    skippedPlugins: plugins.filter(p => p.skipped).length,
  }
}
