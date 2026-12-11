import type { LanguageModelV4ToolCall } from '@ai-sdk/provider'
import type { ToolSet } from 'ai'
import { describe, expect, it } from 'vitest'
import { repairToolCallJson, repairToolCallJsonInput } from './tool-call-json-repair'
import { withCallRouting } from './tool-call-routing'

function toolCall(input: string): LanguageModelV4ToolCall {
  return {
    type: 'tool-call',
    toolCallId: 'tc1',
    toolName: 'code_execution',
    input,
  }
}

describe('repairToolCallJsonInput', () => {
  it('repairs partial JSON input without mutating the original tool call', async () => {
    const original = toolCall('{"code":"console.log(1)",')
    const repaired = await repairToolCallJsonInput(original)

    expect(original.input).toBe('{"code":"console.log(1)",')
    expect(repaired).toMatchObject({
      toolCallId: 'tc1',
      toolName: 'code_execution',
      input: '{"code":"console.log(1)"}',
    })
  })

  it('repairs JSON wrapped in a markdown code fence', async () => {
    const repaired = await repairToolCallJsonInput(toolCall('```json\n{"code":"console.log(1)",}\n```'))

    expect(repaired?.input).toBe('{"code":"console.log(1)"}')
  })

  it('extracts JSON object from surrounding text', async () => {
    const repaired = await repairToolCallJsonInput(toolCall('Use this: {"code":"console.log(1)"} thanks'))

    expect(repaired?.input).toBe('{"code":"console.log(1)"}')
  })

  it('returns null when the input cannot be repaired into an object', async () => {
    await expect(repairToolCallJsonInput(toolCall('not json'))).resolves.toBeNull()
  })
})

describe('repairToolCallJson', () => {
  // A proxy that runs calls to full MCP tool names, as deferred MCP exposure offers.
  const deferred = {
    tool_invoke: withCallRouting({}, ({ toolName, args }) =>
      toolName.startsWith('mcp__') ? { toolName: 'tool_invoke', args: { name: toolName, params: args } } : undefined
    ),
  } as unknown as ToolSet
  const repair = (call: LanguageModelV4ToolCall, tools: ToolSet) =>
    repairToolCallJson({ toolCall: call, tools } as Parameters<typeof repairToolCallJson>[0])
  const mcpCall = (input: string): LanguageModelV4ToolCall => ({
    ...toolCall(input),
    toolName: 'mcp__arxiv__search_papers',
  })

  it('runs a call to a missing tool as the call a tool in the set routes it to', async () => {
    await expect(repair(mcpCall('{"query":"llm",}'), deferred)).resolves.toMatchObject({
      toolCallId: 'tc1',
      toolName: 'tool_invoke',
      input: '{"name":"mcp__arxiv__search_papers","params":{"query":"llm"}}',
    })
    await expect(repair(mcpCall(''), deferred)).resolves.toMatchObject({
      input: '{"name":"mcp__arxiv__search_papers","params":{}}',
    })
  })

  it('keeps the unknown-tool error when no tool routes the call or its input cannot be parsed', async () => {
    await expect(repair(toolCall('{}'), deferred)).resolves.toBeNull()
    await expect(repair(mcpCall('not json'), deferred)).resolves.toBeNull()
    await expect(repair(mcpCall('{}'), {})).resolves.toBeNull()
  })
})
