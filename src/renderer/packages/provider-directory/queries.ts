import { queryOptions } from '@tanstack/react-query'
import { fetchProviderDirectory, fetchProviderDirectoryMatch, fetchProviderDirectorySite } from '@/packages/remote'

const DIRECTORY_STALE_TIME = 10 * 60 * 1000

export const providerDirectoryQuery = () =>
  queryOptions({
    queryKey: ['provider-directory'],
    queryFn: ({ signal }) => fetchProviderDirectory(signal),
    staleTime: DIRECTORY_STALE_TIME,
    gcTime: 60 * 60 * 1000,
  })

export const providerDirectorySiteQuery = (siteId: string) =>
  queryOptions({
    queryKey: ['provider-directory', siteId],
    queryFn: ({ signal }) => fetchProviderDirectorySite(siteId, signal),
    staleTime: DIRECTORY_STALE_TIME,
    gcTime: 60 * 60 * 1000,
  })

export const providerDirectoryMatchQuery = (host: string) =>
  queryOptions({
    queryKey: ['provider-directory-match', host],
    queryFn: ({ signal }) => fetchProviderDirectoryMatch(host, signal),
    staleTime: DIRECTORY_STALE_TIME,
    gcTime: 60 * 60 * 1000,
    retry: false,
  })
