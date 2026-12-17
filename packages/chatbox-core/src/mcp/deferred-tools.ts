import type { JSONSchema7 } from '@ai-sdk/provider'
import { type ToolCallTarget, withCallRouting } from '@shared/models/tool-call-routing'
import { asSchema, type JSONValue, type ModelMessage, type ToolSet } from 'ai'
import { flattenMCPToolGroups, nameMCPTools } from './controller'
import type { MCPToolGroup } from './types'
import { validatedToolSchema } from './validated-tool-schema'

/** MCP tools are sent as definitions until they reach both limits; then they are reached through the tools below. */
export const DEFERRED_MCP_MIN_TOOLS = 5
/** About 10% of a 64k context window. */
export const DEFERRED_MCP_MIN_TOKENS = 6000

const NAME_LIST_TOKEN_BUDGET = 1500
const SEARCH_LIMIT = 8
const CJK = /[぀-ヿ㐀-鿿가-힯]/g
const STOP_WORDS = new Set('a an and are as at be by for from in is it of on or that the this to with'.split(' '))

interface Entry {
  /** The name shown to the model: the server's tool name, or the full name when servers share it. */
  id: string
  /** The tool name the server declares. */
  name: string
  /** `mcp__server__tool`, the name the tool has when sent as a definition. */
  fullName: string
  serverId: string
  server: string
  description: string
  schema: JSONSchema7
  tool: ToolSet[string]
}

// shortcut: chars/4 plus one per CJK character; use a real tokenizer if the threshold needs precision.
function estimateTokens(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0
  return cjk + Math.ceil((text.length - cjk) / 4)
}

/**
 * Lowercased search terms: camelCase and separators split words in any script, CJK runs become overlapping bigrams.
 * shortcut: other scripts written without spaces (Thai, Lao, Khmer) stay whole runs; segment them if their servers
 * search poorly.
 */
export function searchTerms(text: string): string[] {
  const terms: string[] = []
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
  for (const run of spaced.match(/[぀-ヿ㐀-鿿가-힯]+|(?:(?![぀-ヿ㐀-鿿가-힯])[\p{L}\p{M}\p{N}])+/gu) ?? []) {
    if (!/^[぀-ヿ㐀-鿿가-힯]/.test(run)) {
      if (run.length < 2 || STOP_WORDS.has(run)) continue
      terms.push(run.length > 3 && run.endsWith('s') && !run.endsWith('ss') ? run.slice(0, -1) : run)
    } else if (run.length === 1) {
      terms.push(run)
    } else {
      for (let i = 0; i < run.length - 1; i++) terms.push(run.slice(i, i + 2))
    }
  }
  return terms
}

function schemaText(schema: unknown, parts: string[]): void {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return
  const node = schema as Record<string, unknown>
  if (typeof node.description === 'string') parts.push(node.description)
  if (node.properties && typeof node.properties === 'object') {
    for (const [name, property] of Object.entries(node.properties)) {
      parts.push(name)
      schemaText(property, parts)
    }
  }
  schemaText(node.items, parts)
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    if (Array.isArray(node[key])) for (const child of node[key]) schemaText(child, parts)
  }
}

// shortcut: script-based guess that labels Latin-script languages other than English, and servers without CJK
// descriptions, English; detect languages properly if such servers search poorly.
function descriptionLanguage(text: string): string {
  const count = (pattern: RegExp) => text.match(pattern)?.length ?? 0
  const cjk = count(CJK)
  if (cjk === 0 || cjk * 4 < count(/[A-Za-z]/g)) return 'English'
  if (count(/[぀-ヿ]/g)) return 'Japanese'
  if (count(/[가-힯]/g)) return 'Korean'
  return 'Chinese'
}

function firstLine(text: string, max: number): string {
  const line = (text.split(/\r?\n/).find((value) => value.trim()) ?? '').trim().replace(/\s+/g, ' ')
  return line.length > max ? `${line.slice(0, max)}…` : line
}

/** BM25 over names (counted twice), descriptions, parameter text and server names. */
function createSearch(entries: Entry[]) {
  const documents = entries.map((entry) => {
    const parts = [entry.fullName, entry.fullName, entry.description, entry.server]
    schemaText(entry.schema, parts)
    const counts = new Map<string, number>()
    for (const term of searchTerms(parts.join(' '))) counts.set(term, (counts.get(term) ?? 0) + 1)
    return counts
  })
  const lengths = documents.map((counts) => [...counts.values()].reduce((sum, value) => sum + value, 0))
  const averageLength = lengths.reduce((sum, value) => sum + value, 0) / entries.length || 1
  return (query: string): Entry[] => {
    const terms = [...new Set(searchTerms(query))]
    const weights = terms.map((term) => {
      const frequency = documents.filter((counts) => counts.has(term)).length
      return Math.log(1 + (entries.length - frequency + 0.5) / (frequency + 0.5))
    })
    return entries
      .map((entry, index) => {
        const norm = 1.2 * (0.25 + (0.75 * lengths[index]) / averageLength)
        let score = 0
        terms.forEach((term, termIndex) => {
          const count = documents[index].get(term)
          if (count) score += (weights[termIndex] * count * 2.2) / (count + norm)
        })
        return { entry, score }
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .map(({ entry }) => entry)
  }
}

function inputName(input: unknown): unknown {
  return input && typeof input === 'object' ? (input as { name?: unknown }).name : undefined
}

/**
 * Exposes MCP tools to the model. Small sets keep their definitions; larger sets are listed by name in
 * the instructions and reached through tool_search, tool_inspect and tool_invoke, so the request's tool
 * definitions stay the same for the whole conversation.
 */
export async function exposeMCPTools(groups: MCPToolGroup[]): Promise<{ tools: ToolSet; instructions: string }> {
  const tools = flattenMCPToolGroups(groups)
  const entries: Entry[] = await Promise.all(
    nameMCPTools(groups).map(async ({ group, toolName, name }) => {
      const tool = group.tools[toolName]
      return {
        id: toolName,
        name: toolName,
        fullName: name,
        serverId: group.serverId,
        server: group.server,
        description: typeof tool.description === 'string' ? tool.description : '',
        schema: await asSchema(tool.inputSchema).jsonSchema,
        tool,
      }
    })
  )
  for (const entry of entries) {
    if (entries.some((other) => other !== entry && other.name === entry.name)) entry.id = entry.fullName
  }
  const resolve = (name: unknown): Entry[] => {
    if (typeof name !== 'string') return []
    const exact = entries.filter((entry) => entry.id === name || entry.fullName === name)
    return exact.length > 0 ? exact : entries.filter((entry) => entry.name === name)
  }

  const tokens = entries.reduce(
    (sum, entry) => sum + estimateTokens(`${entry.fullName} ${entry.description} ${JSON.stringify(entry.schema)}`),
    0
  )
  if (entries.length < DEFERRED_MCP_MIN_TOOLS || tokens <= DEFERRED_MCP_MIN_TOKENS) {
    // A tool_invoke call from history written while the tools were deferred runs its tool directly.
    const routeInvoke = ({ toolName, args }: ToolCallTarget): ToolCallTarget | undefined => {
      const matches = toolName === 'tool_invoke' ? resolve(inputName(args)) : []
      return matches.length === 1
        ? { toolName: matches[0].fullName, args: (args as { params?: unknown }).params ?? {} }
        : undefined
    }
    return {
      tools: Object.fromEntries(
        Object.entries(tools).map(([name, tool]) => [name, withCallRouting(tool, routeInvoke)])
      ),
      instructions: '',
    }
  }

  const search = createSearch(entries)
  const servers = groups
    .filter((group) => Object.keys(group.tools).length > 0)
    .map((group) => {
      const members = entries.filter((entry) => entry.serverId === group.serverId)
      return {
        members,
        label: `${group.server} (${members.length} ${members.length === 1 ? 'tool' : 'tools'}, ${descriptionLanguage(members.map((entry) => entry.description).join('\n'))})`,
      }
    })

  const unresolved = (name: unknown, matches: Entry[]): string => {
    if (matches.length > 1) {
      return `"${name}" matches several tools: ${matches.map((entry) => entry.id).join(', ')}. Use one of these names.`
    }
    const similar = search(String(name ?? '')).slice(0, 3)
    return `No MCP tool is named "${name}".${similar.length ? ` Similar tools: ${similar.map((entry) => entry.id).join(', ')}.` : ''} Use tool_search to find tools.`
  }
  const describe = (entry: Entry): string =>
    `${entry.id} (MCP server: ${entry.server})\n${entry.description}\nParameters (JSON Schema): ${JSON.stringify(entry.schema)}`
  const hasSeen = (messages: ModelMessage[], entry: Entry): boolean =>
    messages.some(
      (message) =>
        message.role === 'assistant' &&
        Array.isArray(message.content) &&
        message.content.some((part) => {
          if (part.type !== 'tool-call' || (part.toolName !== 'tool_inspect' && part.toolName !== 'tool_invoke')) {
            return false
          }
          const matches = resolve(inputName(part.input))
          return matches.length === 1 && matches[0] === entry
        })
    )
  const textOutput = ({ output }: { output: unknown }) => ({ type: 'text' as const, value: String(output) })

  let budget = NAME_LIST_TOKEN_BUDGET
  const listing = servers.map(({ members, label }) => {
    const line = `- ${label}: ${members.map((entry) => entry.id).join(', ')}`
    budget -= estimateTokens(line)
    return budget >= 0 ? line : `- ${label}: use tool_search to find these tools`
  })

  // A call to a full MCP tool name, such as one from history written while the tools were sent as definitions,
  // runs through tool_invoke and its checks.
  const routeToInvoke = ({ toolName, args }: ToolCallTarget): ToolCallTarget | undefined =>
    toolName.startsWith('mcp__') ? { toolName: 'tool_invoke', args: { name: toolName, params: args ?? {} } } : undefined

  return {
    tools: {
      tool_search: {
        description:
          'Search the MCP tools that are not in your tool list. Returns matching tool names with short descriptions.',
        inputSchema: validatedToolSchema({
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: "Keywords, in the language of the server's tool descriptions",
            },
          },
          required: ['query'],
        }),
        execute: (input) => {
          const { query } = input as { query: string }
          const hits = search(query)
          if (hits.length === 0) {
            return `No MCP tools matched "${query}". Servers: ${servers.map(({ label }) => label).join('; ')}. Try other keywords in the language of the server's tool descriptions.`
          }
          const lines = hits
            .slice(0, SEARCH_LIMIT)
            .map((entry) => `- ${entry.id} (${entry.server}): ${firstLine(entry.description, 120)}`)
          if (hits.length > SEARCH_LIMIT) {
            lines.push(`${hits.length - SEARCH_LIMIT} more matched; use more specific keywords to narrow them down.`)
          }
          lines.push('Call tool_inspect with a name to read its parameters.')
          return lines.join('\n')
        },
        toModelOutput: textOutput,
      },
      tool_inspect: {
        description: 'Show the full description and parameters of an MCP tool. Call it before tool_invoke.',
        inputSchema: validatedToolSchema({
          type: 'object',
          properties: { name: { type: 'string', description: 'Tool name' } },
          required: ['name'],
        }),
        execute: (input) => {
          const { name } = input as { name: string }
          const matches = resolve(name)
          if (matches.length !== 1) return unresolved(name, matches)
          return `${describe(matches[0])}\nCall tool_invoke with name "${matches[0].id}" and params matching this schema.`
        },
        toModelOutput: textOutput,
      },
      tool_invoke: withCallRouting<ToolSet[string]>(
        {
          description:
            'Call an MCP tool by name with params matching its parameters. Read them with tool_inspect first.',
          inputSchema: validatedToolSchema(
            {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Tool name' },
                params: { type: 'object', description: "Arguments matching the tool's parameters" },
              },
              required: ['name'],
            },
            {
              // Models sometimes send params as a JSON string or spread them beside the name.
              normalize: (value) => {
                if (!value || typeof value !== 'object' || Array.isArray(value)) return value
                const { name, params, ...rest } = value as Record<string, unknown>
                if (typeof params === 'string') {
                  try {
                    return { name, params: JSON.parse(params) }
                  } catch {
                    return value
                  }
                }
                return { name, params: params ?? rest }
              },
            }
          ),
          execute: async (input, options) => {
            const { name, params } = input as { name: string; params: Record<string, unknown> }
            const matches = resolve(name)
            if (matches.length !== 1) return unresolved(name, matches)
            const [entry] = matches
            if (!hasSeen(options.messages ?? [], entry)) {
              return `Not executed: read the parameters first.\n${describe(entry)}\nCall tool_invoke again with params matching this schema.`
            }
            const validation = await asSchema(entry.tool.inputSchema).validate?.(params)
            if (validation && !validation.success) throw validation.error
            if (!entry.tool.execute) throw new Error(`MCP tool ${entry.id} cannot be executed`)
            return entry.tool.execute(validation ? validation.value : params, options)
          },
          toModelOutput: ({ toolCallId, input, output }: { toolCallId: string; input: unknown; output: unknown }) => {
            const matches = resolve(inputName(input))
            const delegate =
              typeof output !== 'string' && matches.length === 1 ? matches[0].tool.toModelOutput : undefined
            if (delegate) {
              return delegate({ toolCallId, input: (input as { params?: unknown } | undefined)?.params ?? {}, output })
            }
            return typeof output === 'string'
              ? { type: 'text' as const, value: output }
              : { type: 'json' as const, value: output as JSONValue }
          },
        },
        routeToInvoke
      ),
    },
    instructions: `
## MCP Tools
Tools from the user's MCP servers are not in your tool list. To use one, call tool_inspect with its name to read its description and parameters, then call tool_invoke with the same name and params that match. When no listed name clearly fits, call tool_search with keywords in the language of that server's tool descriptions.
${listing.join('\n')}
`,
  }
}
