import { getBuiltinServerConfig as buildConfig } from '@chatbox/core/mcp'
import { getLicenseKey } from '@/stores/settingActions'

export { BUILTIN_MCP_SERVERS, type BuildinMCPServerConfig } from '@chatbox/core/mcp'
export function getBuiltinServerConfig(id: string, licenseKey?: string) {
  return buildConfig(id, licenseKey || getLicenseKey())
}
