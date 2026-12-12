import type { ToolSet } from 'ai'

/** A call addressed to a tool by name. */
export interface ToolCallTarget {
  toolName: string
  args: unknown
}

/**
 * A tool that also runs calls addressed to names outside the tool set, such as names a model repeats from history
 * written while the same tools were offered under other names.
 */
export interface RoutingTool {
  routeCall(call: ToolCallTarget): ToolCallTarget | undefined
}

export function withCallRouting<T extends object>(tool: T, routeCall: RoutingTool['routeCall']): T & RoutingTool {
  return { ...tool, routeCall }
}

function isRoutingTool(tool: object): tool is RoutingTool {
  return typeof (tool as Partial<RoutingTool>).routeCall === 'function'
}

/** The call to run with these tools: the call itself when its tool exists, otherwise the call a tool routes it to. */
export function resolveToolCall(tools: ToolSet, call: ToolCallTarget): ToolCallTarget | undefined {
  if (tools[call.toolName]) return call
  for (const tool of Object.values(tools)) {
    const routed = isRoutingTool(tool) ? tool.routeCall(call) : undefined
    if (routed && tools[routed.toolName]) return routed
  }
  return undefined
}
