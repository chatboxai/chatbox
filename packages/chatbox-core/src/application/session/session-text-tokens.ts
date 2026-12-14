import type { Message } from '../../types/session'
import { getSessionMessageTokenizationText } from './message-derived-data'

export function withoutEstimatedTextTokens(message: Message): Message {
  const {
    tokenCountMap: _counts,
    tokenCalculatedAt: _clocks,
    tokenCountApproximate: _approximate,
    ...content
  } = message
  return content
}

export function restoreMessageTextTokens(message: Message, original: Message): Message {
  const content = withoutEstimatedTextTokens(message)
  if (
    message.contentParts !== original.contentParts &&
    getSessionMessageTokenizationText(message) !== getSessionMessageTokenizationText(original)
  )
    return content
  const restored = {
    ...content,
    tokenCountMap: original.tokenCountMap,
    tokenCalculatedAt: original.tokenCalculatedAt,
    tokenCountApproximate: original.tokenCountApproximate,
  }
  const keys = Object.keys({ ...original, ...restored }) as (keyof Message)[]
  return keys.every((key) => restored[key] === original[key]) ? original : restored
}
