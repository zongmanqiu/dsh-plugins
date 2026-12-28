import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compareSemver } from './semver.mjs'

/**
 * Host-side contract used by the two plugins. A failure here means DSH changed
 * one of the internal interfaces the plugin relies on, so the plugin needs an
 * adaptation instead of being blocked by a version-number range.
 */
export const CONTRACT_CHECKS = [
  {
    id: 'conversation-css',
    packageDir: 'conversation',
    file: 'src/client/skeleton/ConversationRoot.module.css',
    tokens: [
      '--dsh-chat-content-width-resolved',
      '--dsh-conversation-column-width',
      '--dsh-conversation-viewport-width',
      '--dsh-chat-end-reserve',
    ],
  },
  {
    id: 'conversation-dom',
    packageDir: 'conversation',
    file: 'src/client/skeleton/ConversationContent.tsx',
    tokens: ['data-conversation-content', 'data-conversation-variant'],
  },
  {
    id: 'width-handle',
    packageDir: 'conversation',
    file: 'src/client/skeleton/ConversationWidthControls.tsx',
    tokens: ['data-width-handle'],
  },
  {
    id: 'turn-navigator',
    packageDir: 'chat',
    file: 'src/client/chat/TurnNavigator.module.css',
    tokens: [
      'width: max(0px, calc((100% - var(--dsh-chat-content-width, 100%)) / 2));',
      '@container (width < 74px)',
    ],
  },
  {
    id: 'session-panel-dom',
    packageDir: 'sessionPanel',
    file: 'src/client/SessionPanel.tsx',
    tokens: ['data-session-panel-probe'],
  },
  {
    id: 'session-panel-css',
    packageDir: 'sessionPanel',
    file: 'src/client/SessionPanel.module.css',
    tokens: ['--dsh-session-panel-reserve-room'],
  },
  {
    id: 'tools-service',
    packageDir: 'tools',
    file: 'src/index.ts',
    tokens: ['tools: ToolsService', "super(ctx, 'tools')", 'register(tool: ToolDefinition)'],
  },
]

/**
 * Check the host source markers for the internal APIs used by the plugins.
 * @param {{ conversation: string, chat: string, sessionPanel: string, tools: string }} dirs Package roots.
 */
export function checkHostContracts(dirs) {
  const checks = CONTRACT_CHECKS.map((check) => {
    const file = join(dirs[check.packageDir], check.file)
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch (error) {
      return {
        id: check.id,
        packageDir: check.packageDir,
        file: check.file,
        ok: false,
        missing: [...check.tokens],
        error: error instanceof Error ? error.message : String(error),
      }
    }
    const missing = check.tokens.filter(token => !text.includes(token))
    return {
      id: check.id,
      packageDir: check.packageDir,
      file: check.file,
      ok: missing.length === 0,
      missing,
    }
  })
  return { ok: checks.every(check => check.ok), checks }
}

const LOWER_BOUND_ONLY = /^>=(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/

/**
 * DSH evaluates engines.dsh with semver `includePrerelease: true`. A single
 * lower bound (like dsh-restart-now's `>=0.2.0-0`) keeps the visible version
 * requirement while accepting every later stable and prerelease DSH version.
 * An upper bound or a caret/tilde range would block on a pure version bump.
 * @param {Record<string, any>} manifest Parsed package.json.
 * @param {string} [runtimeVersion] Current DSH version, when known.
 * @returns {string[]} Human-readable problems; empty means a valid lower bound.
 */
export function checkVersionRequirement(manifest, runtimeVersion) {
  const problems = []
  const engines = manifest.engines
  if (!engines || typeof engines !== 'object' || Array.isArray(engines) || !Object.prototype.hasOwnProperty.call(engines, 'dsh')) {
    problems.push('engines.dsh must declare the minimum supported DSH version (for example >=0.4.0-rc.1)')
  } else if (typeof engines.dsh !== 'string') {
    problems.push('engines.dsh must be a string')
  } else {
    const match = LOWER_BOUND_ONLY.exec(engines.dsh.trim())
    if (!match) {
      problems.push(`engines.dsh must be one lower-bound range like >=0.4.0-rc.1, with no upper bound, caret, tilde, wildcard, or union (got ${JSON.stringify(engines.dsh)})`)
    } else if (runtimeVersion !== undefined) {
      try {
        if (compareSemver(runtimeVersion, match[1]) < 0) {
          problems.push(`DSH ${runtimeVersion} is below the declared minimum ${match[1]}`)
        }
      } catch (error) {
        problems.push(`cannot compare DSH ${runtimeVersion} with ${match[1]}: ${error instanceof Error ? error.message : error}`)
      }
    }
  }
  const peers = manifest.peerDependencies
  if (peers && typeof peers === 'object' && !Array.isArray(peers)) {
    for (const name of Object.keys(peers)) {
      if (name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')) {
        problems.push(`peerDependencies.${name} is redundant with engines.dsh and ignored by DSH when engines.dsh is present; omit it`)
      }
    }
  }
  return problems
}
