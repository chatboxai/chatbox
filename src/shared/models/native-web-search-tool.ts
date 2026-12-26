import { openai } from '@ai-sdk/openai'
import type { ToolSet } from 'ai'

/**
 * Whether this request should use the model server's native web search tool
 * (Responses `{"type":"web_search"}`) instead of Chatbox's client-side search tool.
 *
 * Only applies when Web Browsing is enabled for the session, the model speaks the
 * OpenAI Responses protocol, and the user opted in under Web Search settings.
 */
export function shouldUseNativeResponsesWebSearch(
  apiStyle: string | undefined,
  webBrowsing: boolean,
  settingEnabled: boolean
): boolean {
  return webBrowsing && apiStyle === 'openai-responses' && settingEnabled
}

/**
 * OpenAI Responses built-in `web_search` tool as an AI SDK `ToolSet` entry keyed
 * `web_search`.
 *
 * Server-side search executes on the upstream inside the same request: the stream
 * emits `tool-call`/`tool-result` parts marked `providerExecuted: true` (so the AI
 * SDK does not run a client function or wait for another model turn) followed by
 * the final answer text.
 */
export function createNativeResponsesWebSearchTool(): ToolSet[string] {
  return openai.tools.webSearch() as unknown as ToolSet[string]
}

/**
 * Keeps models that also have local function tools (Python `code_execution`,
 * memory tools) from trying to fetch RSS/pages through the offline sandbox
 * alongside native `web_search`.
 */
export const NATIVE_RESPONSES_SEARCH_INSTRUCTIONS = `
## Native Web Search
The \`web_search\` tool runs on the model server and returns results directly. Use \`web_search\` for any web search or current-information question. Do NOT use \`code_execution\` or other local tools to fetch web pages/RSS feeds, and never emit placeholder tool calls — local code execution has no internet access. Once \`web_search\` results are available, synthesize the answer (with source links) instead of issuing repeated duplicate searches.
`
