import type { ProviderBalanceTarget } from '@chatbox/core/provider-balance'
import { useQuery } from '@tanstack/react-query'

export function useProviderBalance(target: ProviderBalanceTarget | undefined, fetchFn: typeof fetch = fetch) {
  const query = target?.query
  const balance = useQuery({
    queryKey: ['provider-balance', target?.providerId ?? '', query?.scopeId ?? ''],
    enabled: !!query,
    queryFn: ({ signal }) => {
      if (!query) throw new Error('Provider balance is unavailable')
      return query.load(fetchFn, signal)
    },
    staleTime: 300_000,
    gcTime: 1_800_000,
    retry: false,
  })
  return {
    snapshot: balance.data,
    loading: balance.isFetching,
    paused: balance.isPaused,
    failed: balance.isError && !balance.isFetching,
    refresh: () => balance.refetch({ cancelRefetch: false }),
  }
}
