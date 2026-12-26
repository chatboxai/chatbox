import { describe, expect, it } from 'vitest'
import {
  extractSearchQueries,
  extractSearchResults,
  isNativeServerWebSearchPart,
  isWebSearchEmptyResult,
} from './web-search-extract'

describe('web-search-extract', () => {
  it('keeps supporting client-side search results and args.query', () => {
    const part = {
      state: 'result',
      args: { query: 'chatbox' },
      result: { searchResults: [{ title: 'T', link: 'https://a.example', snippet: 's' }] },
    }
    expect(extractSearchResults(part)).toHaveLength(1)
    expect(extractSearchQueries([part])).toEqual(['chatbox'])
    expect(isNativeServerWebSearchPart(part)).toBe(false)
    expect(isWebSearchEmptyResult([part])).toBe(false)
  })

  it('extracts queries and sources from OpenAI Responses native web_search action payloads', () => {
    const part = {
      state: 'result',
      providerExecuted: true,
      args: {},
      result: {
        action: {
          type: 'search',
          query: '广州 天气',
          sources: [
            { type: 'url', url: 'https://weather.example/1', title: 'Weather 1' },
            { type: 'url', url: 'https://weather.example/2' },
            { type: 'bad', title: 'missing url' },
          ],
        },
      },
    }
    expect(extractSearchQueries([part])).toEqual(['广州 天气'])
    expect(extractSearchResults(part)).toEqual([
      { title: 'Weather 1', link: 'https://weather.example/1', snippet: '' },
      { title: 'https://weather.example/2', link: 'https://weather.example/2', snippet: '' },
    ])
    expect(isNativeServerWebSearchPart(part)).toBe(true)
    expect(isWebSearchEmptyResult([part])).toBe(false)
  })

  it('treats a completed native search without sources as completed rather than failed', () => {
    const part = {
      state: 'result',
      providerExecuted: true,
      args: {},
      result: { action: { type: 'search', query: 'news' } },
    }
    expect(extractSearchResults(part)).toEqual([])
    expect(extractSearchQueries([part])).toEqual(['news'])
    expect(isWebSearchEmptyResult([part])).toBe(false)
  })

  it('still flags a finished client search with zero results as unsuccessful', () => {
    const part = { state: 'result', args: { query: 'nothing' }, result: { searchResults: [] } }
    expect(isWebSearchEmptyResult([part])).toBe(true)
  })
})
