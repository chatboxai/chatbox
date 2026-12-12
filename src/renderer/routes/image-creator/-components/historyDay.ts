/** Day heading for a history group: today and yesterday by name, older days as a date. */
export function formatHistoryDay(timestamp: number, language: string, now = Date.now()) {
  const startOfDay = (time: number) => {
    const date = new Date(time)
    date.setHours(0, 0, 0, 0)
    return date.getTime()
  }
  const days = Math.round((startOfDay(now) - startOfDay(timestamp)) / 86_400_000)
  if (days === 0 || days === 1) {
    const label = new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(-days, 'day')
    return label.charAt(0).toLocaleUpperCase(language) + label.slice(1)
  }
  return new Date(timestamp).toLocaleDateString(language)
}
