import { isExpectedGenerationError } from '@shared/models/error-classification'
import { toBooleanString } from '@/analytics/values'
import { reportError } from '@/utils/sentry'

function sanitizeProviderTag(provider: string): string {
  return provider.startsWith('custom-provider-') ? 'custom' : provider
}

function sanitizeToolNameTag(toolName: string): string {
  const parts = toolName.split('__')
  return parts[0] === 'mcp' && parts.length >= 3 ? `mcp__${parts.slice(2).join('__')}` : toolName
}

export function captureAgentModeException(
  error: unknown,
  context: {
    operation:
      | 'suggestion'
      | 'suggestion_model'
      | 'generation'
      | 'tool_pause_continue'
      | 'tool_retry'
      | 'full_access_bypass'
    provider?: string
    model?: string
    agentMode?: string
    fullAccess?: boolean
    toolName?: string
    pauseType?: string
    operationType?: string
  }
) {
  if (isExpectedGenerationError(error)) return
  const customProvider = context.provider?.startsWith('custom-provider-') === true
  const tags: Record<string, string> = {}
  if (context.provider) tags.provider = sanitizeProviderTag(context.provider)
  if (context.model && !customProvider) tags.model = context.model
  if (context.agentMode) tags.agent_mode = context.agentMode
  if (context.fullAccess !== undefined) tags.full_access = toBooleanString(context.fullAccess)
  if (context.toolName) tags.tool_name = sanitizeToolNameTag(context.toolName)
  if (context.pauseType) tags.pause_type = context.pauseType
  if (context.operationType) tags.operation_type = context.operationType
  reportError(error, { domain: 'agent-mode', operation: context.operation, priority: 'high', tags })
}
