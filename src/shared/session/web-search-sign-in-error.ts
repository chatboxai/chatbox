import { ChatboxAIAPIError } from '../models/errors'
import type { Message } from '../types'

/** The Chatbox API error a web_search tool call reports when Chatbox AI search needs a signed-in licence. */
export const CHATBOX_SEARCH_LICENSE_REQUIRED = ChatboxAIAPIError.codeNameMap.chatbox_search_license_key_required.code

export function messageHasChatboxSearchSignInError(message: Message | undefined): boolean {
  return (message?.contentParts ?? []).some((part) => {
    if (part.type !== 'tool-call' || part.toolName !== 'web_search' || part.state !== 'error') return false
    const result = part.result as { errorCode?: unknown } | undefined
    return result?.errorCode === CHATBOX_SEARCH_LICENSE_REQUIRED
  })
}
