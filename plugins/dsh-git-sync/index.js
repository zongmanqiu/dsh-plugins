import { Config, normalizeConfig } from './lib/config.js'
import { resolveDshHome, resolveProfileDir } from './lib/profile.js'
import { getToken, setToken } from './lib/credentials.js'
import { scheduleBoot, shouldRunEveryDays, loadState, saveState } from './lib/schedule.js'
import { createService } from './lib/service.js'
import { registerApi } from './lib/api.js'

export { Config }

// Only core tool registration is a hard dependency. Credentials, the web
// server, and the configuration editor are looked up on demand where used so
// optional host services can disappear without preventing the whole plugin
// from activating.
export const inject = ['tools']

function defineTool(name, description, properties, required, execute) {
  return {
    name,
    description,
    parameters: { type: 'object', properties, required, additionalProperties: false },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    execute,
  }
}

export function apply(ctx, config) {
  const profileDir = resolveProfileDir(ctx)
  const dshHome = resolveDshHome()
  if (!profileDir) throw new Error('profile directory cannot be resolved')

  const configRef = { current: normalizeConfig(config) }
  const service = createService(ctx, {
    profileDir,
    configRef,
    getToken,
    setToken,
    dshHome,
  })

  ctx.effect(() => {
    let running = false
    const runOnce = async () => {
      if (running) return
      running = true
      let token = ''
      try {
        const current = configRef.current
        if (!current.autoSync || !current.repoUrl) return
        if (!shouldRunEveryDays(loadState(profileDir), current.everyDays)) return
        token = await getToken(ctx)
        if (!token) return
        const result = await service.push()
        if (!result.ok) throw new Error(result.error || 'sync failed')
      } catch (error) {
        const state = loadState(profileDir)
        const message = service.safeError(error, token)
        saveState(profileDir, { ...state, lastError: message, lastMessage: `${new Date().toLocaleString()} 同步失败：${message}` })
      } finally {
        running = false
      }
    }
    return scheduleBoot(() => { void runOnce() }, 5000)
  }, 'dsh-git-sync: startup')

  registerApi(ctx, service, getToken)

  ctx.effect(() => {
    const register = (tool) => ctx.tools.register(tool)

    register(defineTool(
      'plugin_sync_status',
      'Report sync settings, token presence, last result, and local snapshots.',
      {},
      [],
      () => service.status(),
    ))

    register(defineTool(
      'plugin_sync_configure',
      'Update sync settings and persist them in the profile.',
      {
        repoUrl: { type: 'string', description: 'HTTPS URL of a private Git repository' },
        autoSync: { type: 'boolean', description: 'Enable automatic sync when the interval has elapsed on DSH launch' },
        everyDays: { type: 'integer', description: 'Automatic sync interval in days, 1 to 30' },
        syncSettings: { type: 'boolean', description: 'Sync entire settings.yaml' },
        syncPluginConfigs: { type: 'boolean', description: 'Sync plugin manifests and standalone config files' },
        syncSessions: { type: 'boolean', description: 'Sync session logs grouped by project folder' },
        force: { type: 'boolean', description: 'Confirm the repository is private when it cannot be verified' },
      },
      [],
      (args) => service.saveSettings(args && typeof args === 'object' ? args : {}),
    ))

    register(defineTool(
      'plugin_sync_set_token',
      'Store or remove the Git access token in DSH local credentials. Call only when the user explicitly provides a token; omit token to remove it. The token is never returned.',
      { token: { type: 'string', description: 'Personal access token with private repository write access; omit to delete' } },
      [],
      (args) => service.setGitToken(args?.token ?? ''),
    ))

    register(defineTool(
      'plugin_sync_now',
      'Push local DSH settings and installed plugins to the repository once.',
      { force: { type: 'boolean', description: 'Confirm the repository is private when it cannot be verified' } },
      [],
      (args) => service.push({ force: Boolean(args?.force) }),
    ))

    register(defineTool(
      'plugin_sync_restore',
      'Pull from the repository and overwrite local settings and plugin list. Call only on explicit user request; creates a local snapshot first and never overwrites the stored token.',
      {
        confirm: { type: 'boolean', description: 'Must be true to acknowledge overwriting local settings' },
        force: { type: 'boolean', description: 'Confirm the repository is private when it cannot be verified' },
      },
      [],
      (args) => service.pull({ confirm: Boolean(args?.confirm), force: Boolean(args?.force) }),
    ))
  }, 'dsh-git-sync: tools')
}
