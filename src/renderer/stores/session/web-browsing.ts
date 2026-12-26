export function resolveWebBrowsingMode(
  sessionId: string,
  _provider: string | undefined,
  sessionWebBrowsingMap: Record<string, boolean | undefined>,
  newSessionWebBrowsingDefault: boolean | undefined
): boolean {
  const sessionValue = sessionWebBrowsingMap[sessionId]
  if (sessionValue !== undefined) {
    return sessionValue
  }
  if (sessionId === 'new' && newSessionWebBrowsingDefault !== undefined) {
    return newSessionWebBrowsingDefault
  }
  // Open build default: Web Search is ON for every provider out of the box so users
  // never have to find the per-session toggle before asking a question. Explicitly
  // turning it off (in the session map or the remembered new-chat default) is kept.
  return true
}
