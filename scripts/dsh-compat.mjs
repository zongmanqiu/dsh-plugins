import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkHostContracts, checkVersionRequirement } from './lib/contracts.mjs'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..')

/**
 * Check the current DSH installation against the plugins' runtime contracts.
 * @param {{ dshDir: string, pluginsRoot?: string, log?: (line: string) => void }} options
 */
export async function runCompatCheck({ dshDir, pluginsRoot = join(repoRoot, 'plugins'), log = console.log }) {
  const failures = []
  const report = (ok, label, detail = '') => {
    log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`)
    if (!ok) failures.push(`${label}${detail ? `: ${detail}` : ''}`)
  }

  let dshManifest
  try {
    dshManifest = JSON.parse(readFileSync(join(dshDir, 'package.json'), 'utf8'))
  } catch (error) {
    return { ok: false, failures: [`cannot read DSH manifest in ${dshDir}: ${error instanceof Error ? error.message : error}`] }
  }
  if (dshManifest.name !== '@deepseek-ai/dsh') {
    return { ok: false, failures: [`${dshDir} is not the @deepseek-ai/dsh installation (found ${dshManifest.name})`] }
  }
  log(`DSH version: ${dshManifest.version} (${dshDir})`)

  const pluginDirs = readdirSync(pluginsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join(pluginsRoot, entry.name))
    .filter(dir => existsSync(join(dir, 'package.json')))

  for (const pluginDir of pluginDirs) {
    let manifest
    try {
      manifest = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8'))
    } catch (error) {
      report(false, `manifest ${pluginDir}`, `invalid package.json: ${error instanceof Error ? error.message : error}`)
      continue
    }
    const problems = checkVersionRequirement(manifest, dshManifest.version)
    report(problems.length === 0, `manifest ${manifest.name}: DSH minimum version with no upper bound`, problems.join('; '))
  }

  const scopeRoot = dirname(dshDir)
  const contracts = checkHostContracts({
    conversation: join(scopeRoot, 'dsh-client-ui-conversation'),
    chat: join(scopeRoot, 'dsh-client-ui-chat'),
    sessionPanel: join(scopeRoot, 'dsh-client-ui-session-panel'),
    tools: join(scopeRoot, 'dsh-tools'),
  })
  for (const check of contracts.checks) {
    report(check.ok, `contract ${check.id}`, check.ok ? '' : check.error ?? `missing: ${check.missing.join(', ')}`)
  }

  try {
    const gitSyncEntry = pathToFileURL(join(pluginsRoot, 'dsh-git-sync', 'index.js')).href
    const module = await import(`${gitSyncEntry}?compat=${Date.now()}`)
    const inject = Array.isArray(module.inject) ? module.inject : []
    report(JSON.stringify(inject) === JSON.stringify(['tools']),
      'dsh-git-sync injects only core tools service',
      `inject = ${JSON.stringify(inject)}`)
  } catch (error) {
    report(false, 'dsh-git-sync host entry', error instanceof Error ? error.message : String(error))
  }

  return { ok: failures.length === 0, failures }
}

async function main() {
  const args = process.argv.slice(2)
  const dshIndex = args.indexOf('--dsh')
  const rawDshDir = dshIndex >= 0 ? args[dshIndex + 1] : process.env.DSH_INSTALL_DIR
  if (!rawDshDir) {
    throw new Error('DSH install directory is unknown: set DSH_INSTALL_DIR or pass --dsh <dir>')
  }
  const result = await runCompatCheck({ dshDir: resolve(rawDshDir) })
  if (!result.ok) {
    console.error(`\nDSH compatibility check failed (${result.failures.length}):`)
    for (const failure of result.failures) console.error(`  - ${failure}`)
    process.exitCode = 1
  } else {
    console.log('\nDSH compatibility check passed.')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`dsh-compat: ${error instanceof Error ? error.message : error}`)
    process.exitCode = 1
  })
}
