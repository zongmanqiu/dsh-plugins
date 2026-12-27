import { readFileSync } from 'node:fs'
import { join } from 'node:path'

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
 * @param {{ conversation: string, sessionPanel: string, tools: string }} dirs Package roots.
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

/**
 * DSH refuses a plugin whose own manifest declares a DSH version requirement.
 * The plugins deliberately avoid both gates so a pure version-number bump does
 * not disable them; real API changes are handled by runtime probes and checks.
 * @param {Record<string, any>} manifest Parsed package.json.
 * @returns {string[]} Human-readable problems; empty means no version gate.
 */
export function checkVersionGate(manifest) {
  const problems = []
  const engines = manifest.engines
  if (engines && typeof engines === 'object' && Object.prototype.hasOwnProperty.call(engines, 'dsh')) {
    problems.push('engines.dsh must be omitted; it blocks loading on otherwise compatible DSH versions')
  }
  const peers = manifest.peerDependencies
  if (peers && typeof peers === 'object') {
    for (const name of Object.keys(peers)) {
      if (name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')) {
        problems.push(`peerDependencies.${name} is a DSH version gate and must be omitted`)
      }
    }
  }
  return problems
}
