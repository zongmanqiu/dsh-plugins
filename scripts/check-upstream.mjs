import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareSemver } from './lib/semver.mjs'
import { checkHostContracts } from './lib/contracts.mjs'
import {
  downloadPackageTarball,
  fetchPackument,
  latestPublishedVersion,
  notifyIssue,
} from './lib/upstream.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGES = {
  conversation: '@deepseek-ai/dsh-client-ui-conversation',
  chat: '@deepseek-ai/dsh-client-ui-chat',
  sessionPanel: '@deepseek-ai/dsh-client-ui-session-panel',
  tools: '@deepseek-ai/dsh-tools',
}

async function main() {
  const args = process.argv.slice(2)
  const baselineIndex = args.indexOf('--baseline')
  let verified = baselineIndex >= 0 ? args[baselineIndex + 1] : undefined
  if (!verified) {
    const configPath = join(repoRoot, '.dsh-compat.json')
    verified = JSON.parse(readFileSync(configPath, 'utf8')).verifiedDshVersion
  }
  if (!verified) throw new Error('verifiedDshVersion is missing from .dsh-compat.json')

  const packument = await fetchPackument('@deepseek-ai/dsh')
  const latest = latestPublishedVersion(packument)
  if (!latest) throw new Error('No published @deepseek-ai/dsh version was found')

  console.log(`Verified DSH baseline: ${verified}`)
  console.log(`Highest published DSH version: ${latest}`)
  if (compareSemver(latest, verified) <= 0) {
    console.log('No newer DSH release. Nothing to check.')
    return
  }

  const scratch = mkdtempSync(join(tmpdir(), 'dsh-upstream-'))
  try {
    const dirs = {}
    for (const [key, name] of Object.entries(PACKAGES)) {
      console.log(`Downloading ${name}@${latest} ...`)
      dirs[key] = await downloadPackageTarball(name, latest, join(scratch, key))
    }
    const contract = checkHostContracts(dirs)
    for (const check of contract.checks) {
      console.log(`${check.ok ? 'ok  ' : 'FAIL'} ${check.id}${check.ok ? '' : ` — ${check.error ?? `missing: ${check.missing.join(', ')}`}`}`)
    }
    if (contract.ok) {
      console.log(`DSH ${latest} still satisfies the plugin contracts.`)
      console.log(`Update verifiedDshVersion in .dsh-compat.json to ${latest} after local verification.`)
      return
    }

    console.error(`\nDSH ${latest} changed internal interfaces used by the plugins.`)
    const repo = process.env.GITHUB_REPOSITORY
    const token = process.env.GITHUB_TOKEN
    if (repo && token) {
      const result = await notifyIssue({ repo, token, version: latest, contract })
      console.error(`GitHub issue #${result.number} (${result.action}) tracks this change.`)
    } else {
      console.error('GITHUB_REPOSITORY and GITHUB_TOKEN are not set; no issue was created.')
    }
    process.exitCode = 1
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`check-upstream: ${error instanceof Error ? error.message : error}`)
    process.exitCode = 1
  })
}
