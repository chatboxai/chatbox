import { resolveToolCall } from '@shared/models/tool-call-routing'
import type { ModelMessage, ToolExecutionOptions, ToolSet } from 'ai'
import { asSchema } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import { searchTerms } from '../search/search-terms'
import { flattenMCPToolGroups } from './controller'
import { exposeMCPTools } from './deferred-tools'
import { mcpToolSchema } from './mcp-tool-schema'
import type { MCPToolGroup } from './types'
import { ToolInputValidationError } from './validated-tool-schema'

const PADDING = 'Additional request options for this call. '.repeat(90)

function mcpTool(description: string, properties: Record<string, { type: string }> = {}, required: string[] = []) {
  return {
    description,
    inputSchema: mcpToolSchema(
      {
        type: 'object',
        properties: { ...properties, options: { type: 'object', description: PADDING } },
        required,
      },
      () => undefined
    ),
    execute: vi.fn(async (input: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(input) }] })),
    toModelOutput: ({ output }: { output: unknown }) => ({
      type: 'text' as const,
      value: `real:${JSON.stringify(output)}`,
    }),
  } satisfies ToolSet[string]
}

function groups(): MCPToolGroup[] {
  return [
    {
      serverId: 'aliyun',
      server: 'aliyun',
      tools: {
        ListProducts: mcpTool('List Alibaba Cloud products and their product codes.'),
        ListProductRegions: mcpTool('List the regions where an Alibaba Cloud product is available.', {
          product: { type: 'string' },
        }),
        CallCLI: mcpTool('Run an Alibaba Cloud CLI command to call cloud APIs.', { command: { type: 'string' } }, [
          'command',
        ]),
      },
    },
    {
      serverId: '东方财富',
      server: '东方财富',
      tools: {
        mx_bond_finance_data: mcpTool(
          '查询债券、可转债的行情、转股价与转股溢价率等数据。',
          { query: { type: 'string' } },
          ['query']
        ),
        mx_stocks_screener: mcpTool('按市盈率、股息率等条件筛选A股股票。', { query: { type: 'string' } }),
        mx_hk_finance_data: mcpTool('查询港股上市公司的财务指标与行情数据。', { query: { type: 'string' } }),
      },
    },
    { serverId: 'docs', server: 'docs', tools: { search: mcpTool('Search documentation pages.') } },
    { serverId: 'web', server: 'web', tools: { search: mcpTool('Search the public web.') } },
  ]
}

function options(messages: ModelMessage[] = []): ToolExecutionOptions<unknown> {
  return { toolCallId: 'call', messages, context: undefined } as ToolExecutionOptions<unknown>
}

function inspected(name: string): ModelMessage[] {
  return [
    {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: 'inspect', toolName: 'tool_inspect', input: { name } }],
    },
  ]
}

function run(tools: ToolSet, name: string, input: unknown, messages: ModelMessage[] = []) {
  return tools[name].execute?.(input, options(messages))
}

describe('flattenMCPToolGroups', () => {
  it('suffixes colliding names by server id, independent of server order', () => {
    const market: MCPToolGroup = { serverId: 'id-market', server: '行情', tools: { status: mcpTool('Report status.') } }
    const weather: MCPToolGroup = {
      serverId: 'id-weather',
      server: '天气',
      tools: { status: mcpTool('Report status.') },
    }
    const nameOf = (order: MCPToolGroup[], group: MCPToolGroup) =>
      Object.entries(flattenMCPToolGroups(order)).find(([, tool]) => tool.execute === group.tools.status.execute)?.[0]

    const marketName = nameOf([market, weather], market)
    expect(marketName).toMatch(/^mcp__status_[0-9a-z]{6}$/)
    expect(nameOf([market, weather], weather)).not.toBe(marketName)
    expect(nameOf([weather, market], market)).toBe(marketName)
    expect(flattenMCPToolGroups([market, weather])[marketName as string].description).toBe(
      '[MCP server: 行情] Report status.'
    )
    expect(Object.keys(flattenMCPToolGroups([market]))).toEqual(['mcp__status'])
  })
})

describe('exposeMCPTools', () => {
  it('keeps small tool sets as direct definitions', async () => {
    const small = groups().slice(0, 1)
    const exposed = await exposeMCPTools(small)
    expect(Object.keys(exposed.tools)).toEqual([
      'mcp__aliyun__ListProducts',
      'mcp__aliyun__ListProductRegions',
      'mcp__aliyun__CallCLI',
    ])
    expect(exposed.instructions).toBe('')
  })

  it('replaces large tool sets with fixed tools and a name list', async () => {
    const { tools, instructions } = await exposeMCPTools(groups())
    expect(Object.keys(tools)).toEqual(['tool_search', 'tool_inspect', 'tool_invoke'])
    expect(instructions).toContain('- aliyun (3 tools, English): ListProducts, ListProductRegions, CallCLI')
    expect(instructions).toContain(
      '- 东方财富 (3 tools, Chinese): mx_bond_finance_data, mx_stocks_screener, mx_hk_finance_data'
    )
    expect(instructions).toContain('- docs (1 tool, English): mcp__docs__search')
    expect(instructions).toContain('- web (1 tool, English): mcp__web__search')
  })

  it('labels servers without descriptions English', async () => {
    const { instructions } = await exposeMCPTools([
      ...groups(),
      { serverId: 'bare', server: 'bare', tools: { list_items: mcpTool('') } },
    ])
    expect(instructions).toContain('- bare (1 tool, English): list_items')
  })

  it('lists only server summaries beyond the name budget', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 400 }, (_, index) => [`generated_tool_${index}`, mcpTool('Generated tool.')])
    )
    const { instructions } = await exposeMCPTools([...groups(), { serverId: 'bulk', server: 'bulk', tools: many }])
    expect(instructions).toContain('- bulk (400 tools, English): use tool_search to find these tools')
    expect(instructions).toContain('mx_bond_finance_data')
  })

  it('ranks search results for Chinese and English queries', async () => {
    const { tools } = await exposeMCPTools(groups())
    const first = async (query: string) => String(await run(tools, 'tool_search', { query })).split('\n')[0]
    expect(await first('可转债 转股溢价率')).toMatch(/^- mx_bond_finance_data /)
    expect(await first('港股 财务')).toMatch(/^- mx_hk_finance_data /)
    expect(await first('product regions')).toMatch(/^- ListProductRegions /)
    expect(await run(tools, 'tool_search', { query: 'zzzz' })).toContain('Servers: aliyun (3 tools, English)')
  })

  it('splits camelCase, separators and CJK bigrams into search terms', () => {
    expect(searchTerms('AlibabaCloud___ListProductRegions')).toEqual(['alibaba', 'cloud', 'list', 'product', 'region'])
    expect(searchTerms('转股溢价率')).toEqual(['转股', '股溢', '溢价', '价率'])
    expect(searchTerms('用API查询')).toEqual(['用', 'api', '查询'])
    expect(searchTerms('Поиск научных статей, café')).toEqual(['поиск', 'научных', 'статей', 'café'])
    expect(searchTerms('البحث عن الأوراق')).toEqual(['البحث', 'عن', 'الأوراق'])
  })

  it('routes calls made while MCP tools were exposed the other way', async () => {
    const deferred = (await exposeMCPTools(groups())).tools
    const direct = { ...(await exposeMCPTools(groups().slice(0, 1))).tools, web_search: deferred.tool_search }
    expect(resolveToolCall(deferred, { toolName: 'mcp__aliyun__CallCLI', args: { command: 'ls' } })).toEqual({
      toolName: 'tool_invoke',
      args: { name: 'mcp__aliyun__CallCLI', params: { command: 'ls' } },
    })
    for (const name of ['CallCLI', 'mcp__aliyun__CallCLI']) {
      expect(resolveToolCall(direct, { toolName: 'tool_invoke', args: { name, params: { command: 'ls' } } })).toEqual({
        toolName: 'mcp__aliyun__CallCLI',
        args: { command: 'ls' },
      })
    }
    expect(resolveToolCall(direct, { toolName: 'web_search', args: { query: 'a' } })).toEqual({
      toolName: 'web_search',
      args: { query: 'a' },
    })
    expect(
      resolveToolCall(direct, { toolName: 'tool_invoke', args: { name: 'web_search', params: {} } })
    ).toBeUndefined()
    expect(resolveToolCall(direct, { toolName: 'mcp__docs__search', args: {} })).toBeUndefined()
  })

  it('finds tools described in scripts other than Latin and CJK', async () => {
    const { tools } = await exposeMCPTools([
      ...groups(),
      {
        serverId: 'papers',
        server: 'papers',
        tools: { find_papers: mcpTool('Поиск научных статей по ключевым словам.') },
      },
    ])
    expect(await run(tools, 'tool_search', { query: 'статей' })).toContain('find_papers (papers)')
  })

  it('inspects tools and reports unknown or shared names without errors', async () => {
    const { tools } = await exposeMCPTools(groups())
    const detail = String(await run(tools, 'tool_inspect', { name: 'CallCLI' }))
    expect(detail).toContain('CallCLI (MCP server: aliyun)')
    expect(detail).toContain('"required":["command"]')
    expect(await run(tools, 'tool_inspect', { name: 'search' })).toContain(
      'matches several tools: mcp__docs__search, mcp__web__search'
    )
    expect(await run(tools, 'tool_inspect', { name: 'ListRegion' })).toContain('Similar tools: ListProductRegions')
  })

  it('returns the parameters instead of executing a tool the model has not inspected', async () => {
    const source = groups()
    const { tools } = await exposeMCPTools(source)
    const output = await run(tools, 'tool_invoke', { name: 'CallCLI', params: { command: 'ecs' } })
    expect(output).toContain('Not executed')
    expect(output).toContain('"required":["command"]')
    expect(source[0].tools.CallCLI.execute).not.toHaveBeenCalled()
  })

  it('validates params and runs the inspected tool', async () => {
    const source = groups()
    const { tools } = await exposeMCPTools(source)
    await expect(run(tools, 'tool_invoke', { name: 'CallCLI', params: {} }, inspected('CallCLI'))).rejects.toThrow(
      ToolInputValidationError
    )
    const output = await run(
      tools,
      'tool_invoke',
      { name: 'CallCLI', params: { command: 'ecs' } },
      inspected('CallCLI')
    )
    expect(output).toEqual({ content: [{ type: 'text', text: '{"command":"ecs"}' }] })
    expect(source[0].tools.CallCLI.execute).toHaveBeenCalledWith(
      { command: 'ecs' },
      expect.objectContaining({ toolCallId: 'call' })
    )
  })

  it('accepts params sent as a JSON string or beside the name', async () => {
    const { tools } = await exposeMCPTools(groups())
    const validate = asSchema(tools.tool_invoke.inputSchema).validate
    expect(await validate?.({ name: 'CallCLI', params: '{"command":"ecs"}' })).toEqual({
      success: true,
      value: { name: 'CallCLI', params: { command: 'ecs' } },
    })
    expect(await validate?.({ name: 'CallCLI', command: 'ecs' })).toEqual({
      success: true,
      value: { name: 'CallCLI', params: { command: 'ecs' } },
    })
  })

  it("delegates results to the real tool's model output", async () => {
    const { tools } = await exposeMCPTools(groups())
    const toModelOutput = tools.tool_invoke.toModelOutput
    expect(
      await toModelOutput?.({ toolCallId: 'call', input: { name: 'CallCLI', params: {} }, output: { ok: 1 } })
    ).toEqual({ type: 'text', value: 'real:{"ok":1}' })
    expect(await toModelOutput?.({ toolCallId: 'call', input: { name: 'CallCLI' }, output: 'Not executed' })).toEqual({
      type: 'text',
      value: 'Not executed',
    })
  })
})
