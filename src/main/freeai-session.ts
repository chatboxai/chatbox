import { randomUUID } from 'node:crypto'

// Only opaque identifiers reach the JSON file and automatic config backups.
// A new process has no mapping, so copied or restored settings cannot load a key.
export function sessionCodec() {
  let secrets = new Map<string, string>()
  const field = /^(api_?key|openrouter_?api_?key)$/i
  return {
    serialize(value: unknown): string {
      const next = new Map<string, string>()
      const result = JSON.stringify(value, (name, entry) => {
        if (!field.test(name) || typeof entry !== 'string' || !entry) return entry
        const id = 'session:' + randomUUID()
        next.set(id, entry)
        return id
      })
      secrets = next
      return result
    },
    deserialize(raw: string) {
      return JSON.parse(raw, (name, entry) =>
        field.test(name) && typeof entry === 'string' ? secrets.get(entry) ?? '' : entry
      )
    },
  }
}
