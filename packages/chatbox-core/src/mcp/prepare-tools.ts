import type { ToolSet } from 'ai'
import { throwIfAborted } from '../utils/abort'
import { getBuiltinServerConfig } from './builtin'
import type { MCPController } from './controller'
import { exposeMCPTools } from './deferred-tools'
import type { MCPServerConfig } from './types'

/** Whether a generation offers MCP tools; when it does not, no server is started for it. */
export function usesMCPTools({
  enabled,
  model,
}: {
  enabled: boolean
  model: { isSupportToolUse(mode: 'agent'): boolean }
}): boolean {
  return enabled && model.isSupportToolUse('agent')
}

export async function prepareRemoteMCPTools({
  controller,
  enabled,
  model,
  settings,
  signal,
}: {
  controller: MCPController
  enabled: boolean
  model: { isSupportToolUse(mode: 'agent'): boolean }
  settings: { mcp: { enabledBuiltinServers: string[]; servers: MCPServerConfig[] }; licenseKey?: string }
  signal: AbortSignal
}): Promise<{ tools: ToolSet; instructions: string; unavailable: string[] }> {
  if (!usesMCPTools({ enabled, model })) return { tools: {}, instructions: '', unavailable: [] }
  throwIfAborted(signal)
  const configs = [
    ...settings.mcp.enabledBuiltinServers
      .map((id) => getBuiltinServerConfig(id, settings.licenseKey))
      .filter((config) => config !== null),
    ...settings.mcp.servers.filter((config) => config.enabled),
  ]
  await Promise.all(
    configs
      .filter((config) => config.transport.type === 'http')
      .map((config) => controller.startServer(config, { interactive: false, signal }))
  )
  throwIfAborted(signal)
  const ready = new Set(
    configs
      .filter(
        (config) => config.transport.type === 'http' && controller.getServer(config.id)?.status.state === 'running'
      )
      .map((config) => config.id)
  )
  return {
    ...(await exposeMCPTools(controller.getAvailableToolGroups(ready))),
    unavailable: configs.filter((config) => !ready.has(config.id)).map((config) => config.name),
  }
}
