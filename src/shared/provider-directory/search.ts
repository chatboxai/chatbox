import type { DirectorySite } from './schema'

function directorySiteSearchText(site: DirectorySite): string {
  return [site.name, site.description ?? '', ...site.endpoints.map((endpoint) => endpoint.api_host)]
    .join(' ')
    .toLowerCase()
}

export function filterDirectorySites<T extends DirectorySite>(sites: readonly T[], search: string): T[] {
  const keyword = search.trim().toLowerCase()
  if (!keyword) return [...sites]
  return sites.filter((site) => directorySiteSearchText(site).includes(keyword))
}
