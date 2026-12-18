export const DEFAULT_CHATBOX_API_ORIGIN = 'https://api.chatboxai.app'

type ChatboxAPIOriginEnvironment = Readonly<Record<string, string | undefined>>

let dynamicChatboxAPIOrigin = DEFAULT_CHATBOX_API_ORIGIN

export function getChatboxAPIOrigin(environment: ChatboxAPIOriginEnvironment = process.env): string {
  if (environment.USE_LOCAL_API) return 'http://localhost:8002'
  if (environment.USE_BETA_API) return 'https://api-beta.chatboxai.app'
  if (environment.USE_NEWDB_API) return 'https://beta-new-db.chatboxai.app'
  return dynamicChatboxAPIOrigin
}

/** Normalizes an injected origin override, falling back to the production Chatbox API origin. */
export function resolveChatboxAPIOrigin(override: string | undefined): string {
  return (override?.trim() || DEFAULT_CHATBOX_API_ORIGIN).replace(/\/+$/, '')
}

export function setDynamicChatboxAPIOrigin(origin: string): void {
  dynamicChatboxAPIOrigin = origin
}

/** True when an environment override pins the origin, so origin probing must not run. */
export function isChatboxAPIOriginOverridden(): boolean {
  return Boolean(process.env.USE_LOCAL_API || process.env.USE_BETA_API || process.env.USE_NEWDB_API)
}
