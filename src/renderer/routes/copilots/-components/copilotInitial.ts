/**
 * The first user-perceived character of a copilot name, so an emoji or a combined sequence such as
 * 🧑‍💻 stays whole instead of being cut in the middle of a surrogate pair.
 */
export function copilotInitial(name: string) {
  const trimmed = name.trim()
  if (!trimmed) return ''
  const first =
    typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(trimmed)[Symbol.iterator]().next().value
          ?.segment
      : Array.from(trimmed)[0]
  return (first ?? '').toUpperCase()
}
