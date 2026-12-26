import { searchNativeWeb } from '@shared/services/native-web-search'
import type { SearchResult } from '@shared/types'
import platform from '@/platform'
import WebSearch from './base'

export class AteveSearch extends WebSearch {
  constructor(private readonly apiKey: string) {
    super()
  }

  async search(query: string, signal?: AbortSignal): Promise<SearchResult> {
    const items = await searchNativeWeb(query, {
      provider: 'ateve',
      apiKey: this.apiKey,
      signal,
      fetchFn: platform.type === 'mobile' ? this.fetchCompat : fetch,
    })
    return { items }
  }
}
