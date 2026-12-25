import { describe, expect, it } from 'vitest'
import type { Message } from '../types/session'
import { formatChatAsMarkdown, formatChatAsTxt } from '../utils/chat-export'
import {
  buildKbCitationHref,
  buildKbCitationMarkdown,
  extractKbCitationsByMessage,
  extractKbCitationsFromMessages,
  getKbPageRange,
  lookupKbCitation,
  parseKbCitationHref,
  stripKbCitationLinks,
} from './citations'

describe('knowledge base citation utilities', () => {
  it('builds and parses 3-segment and 2-segment kb citation hrefs', () => {
    expect(buildKbCitationHref({ kbId: 3, fileId: 7, chunkIndex: 4 })).toBe('kb:3/7/4')
    expect(buildKbCitationHref({ fileId: 7, chunkIndex: 0 })).toBe('kb:7/0')
    expect(parseKbCitationHref('kb:3/7/4')).toEqual({ kbId: 3, fileId: 7, chunkIndex: 4 })
    expect(parseKbCitationHref('kb:7/0')).toEqual({ fileId: 7, chunkIndex: 0 })
    expect(parseKbCitationHref('kb:0/7/4')).toBeNull()
    expect(parseKbCitationHref('kb:3/0/4')).toBeNull()
    expect(parseKbCitationHref('https://example.com')).toBeNull()
    expect(buildKbCitationMarkdown('report [v2].pdf', { kbId: 1, fileId: 2, chunkIndex: 5 })).toBe(
      '[report v2 .pdf](kb:1/2/5)'
    )
    expect(getKbPageRange(3, 3)).toEqual({ start: 3 })
    expect(getKbPageRange(3, 5)).toEqual({ start: 3, end: 5 })
    expect(getKbPageRange(undefined, 5)).toBeUndefined()
  })

  it('strips kb citation links for copy/export while preserving code fences and regular links', () => {
    const input = [
      'According to [manual.pdf](kb:3/7/4) and [[2]](kb:7/5), see [docs](https://example.com).',
      '```md',
      'Example syntax: [manual.pdf](kb:3/7/4)',
      '```',
      'Closing note [guide.md](kb:1/2/0).',
    ].join('\n')

    expect(stripKbCitationLinks(input)).toBe(
      [
        'According to [manual.pdf] and [2], see [docs](https://example.com).',
        '```md',
        'Example syntax: [manual.pdf](kb:3/7/4)',
        '```',
        'Closing note [guide.md].',
      ].join('\n')
    )
  })

  it('extracts snapshots from search and read tool parts and enforces kbId boundaries', () => {
    const messages: Pick<Message, 'contentParts'>[] = [
      {
        contentParts: [
          {
            type: 'tool-call',
            state: 'result',
            toolCallId: 'call-1',
            toolName: 'knowledge_base',
            args: { command: 'search', query: 'retention policy' },
            result: {
              results: [
                {
                  kbId: 2,
                  kbName: 'Handbook',
                  fileId: 10,
                  filename: 'policy.pdf',
                  chunkIndex: 4,
                  text: 'Data is retained for 90 days.',
                  sectionPath: 'Security > Retention',
                  pageStart: 12,
                  pageEnd: 13,
                  matchSource: 'hybrid',
                  matchedSnippet: 'retained for 90 days',
                  score: 0.91,
                },
              ],
            },
          },
          {
            type: 'tool-call',
            state: 'result',
            toolCallId: 'call-2',
            toolName: 'knowledge_base',
            args: { command: 'read', fileId: 10, chunkIndex: 5 },
            result: {
              kbId: 2,
              kbName: 'Handbook',
              fileId: 10,
              filename: 'policy.pdf',
              chunks: [
                {
                  chunkIndex: 5,
                  text: 'Exceptions require VP approval.',
                  sectionPath: 'Security > Exceptions',
                },
              ],
            },
          },
        ],
      },
    ]

    const map = extractKbCitationsFromMessages(messages)
    expect(lookupKbCitation(map, { kbId: 2, fileId: 10, chunkIndex: 4 })).toMatchObject({
      kbId: 2,
      kbName: 'Handbook',
      filename: 'policy.pdf',
      sectionPath: 'Security > Retention',
      pageStart: 12,
      pageEnd: 13,
      query: 'retention policy',
    })
    expect(lookupKbCitation(map, { fileId: 10, chunkIndex: 5 })?.text).toBe('Exceptions require VP approval.')
    expect(lookupKbCitation(map, { kbId: 99, fileId: 10, chunkIndex: 4 })).toBeUndefined()
    expect(lookupKbCitation(map, { kbId: 2, fileId: 999, chunkIndex: 0 })).toBeUndefined()
  })

  it('resolves each reply against the tool results available up to that reply', () => {
    const searchReply = (id: string, text: string): Pick<Message, 'id' | 'contentParts'> => ({
      id,
      contentParts: [
        {
          type: 'tool-call',
          state: 'result',
          toolCallId: `call-${id}`,
          toolName: 'knowledge_base',
          args: { command: 'search', query: 'refunds' },
          result: {
            results: [{ kbId: 1, kbName: 'Policies', fileId: 7, filename: 'refunds.md', chunkIndex: 0, text }],
          },
        },
      ],
    })
    const target = { kbId: 1, fileId: 7, chunkIndex: 0 }

    const byMessage = extractKbCitationsByMessage([
      searchReply('a1', 'Refunds within 30 days.'),
      { id: 'u2', contentParts: [{ type: 'text', text: 'And after the policy update?' }] },
      searchReply('a2', 'Refunds within 90 days.'),
    ])

    expect(lookupKbCitation(byMessage.get('a1'), target)?.text).toBe('Refunds within 30 days.')
    expect(lookupKbCitation(byMessage.get('a2'), target)?.text).toBe('Refunds within 90 days.')
    expect(byMessage.has('u2')).toBe(false)
  })

  it('strips kb citation URIs in Markdown and TXT chat exports', async () => {
    const message: Message = {
      id: 'm1',
      role: 'assistant',
      contentParts: [{ type: 'text', text: 'Refund window is 30 days [policy.pdf](kb:2/10/4).' }],
    }
    const threads = [{ name: 'Main', messages: [message] }]
    const md = await formatChatAsMarkdown('Session', threads)
    const txt = await formatChatAsTxt('Session', threads)

    expect(md).toContain('Refund window is 30 days [policy.pdf].')
    expect(md).not.toContain('kb:2/10/4')
    expect(txt).toContain('Refund window is 30 days [policy.pdf].')
    expect(txt).not.toContain('kb:2/10/4')
  })

  it('handles uppercase KB:, inline code, titled links, legacy array results, and multi-KB fallback collisions', () => {
    const stripped = stripKbCitationLinks(
      [
        'Upper [doc.pdf](KB:1/2/3 "Sec 1") and inline `[doc.pdf](kb:1/2/3)`.',
        '```[code](kb:1/2/3)``` followed by [real.pdf](kb:1/2/3).',
      ].join('\n')
    )
    expect(stripped).toBe(
      ['Upper [doc.pdf] and inline `[doc.pdf](kb:1/2/3)`.', '```[code](kb:1/2/3)``` followed by [real.pdf].'].join('\n')
    )

    const messages: Pick<Message, 'contentParts'>[] = [
      {
        contentParts: [
          {
            type: 'tool-call',
            state: 'result',
            toolCallId: 'legacy-1',
            toolName: 'query_knowledge_base',
            args: { query: 'legacy' },
            result: [{ fileId: 10, filename: 'legacy.pdf', chunkIndex: 0, text: 'Legacy content' }],
          },
          {
            type: 'tool-call',
            state: 'result',
            toolCallId: 'kb-a',
            toolName: 'knowledge_base',
            args: { command: 'search', query: 'alpha' },
            result: {
              results: [
                {
                  kbId: 1,
                  kbName: 'KB A',
                  fileId: 5,
                  filename: 'a.pdf',
                  chunkIndex: 1,
                  text: 'Doc A content',
                  pageStart: 10,
                  pageEnd: 12,
                  matchedSnippet: 'Doc A',
                },
              ],
            },
          },
          {
            type: 'tool-call',
            state: 'result',
            toolCallId: 'kb-b',
            toolName: 'knowledge_base',
            args: { command: 'search', query: 'beta' },
            result: {
              results: [
                {
                  kbId: 2,
                  kbName: 'KB B',
                  fileId: 5,
                  filename: 'b.pdf',
                  chunkIndex: 1,
                  text: 'Doc B',
                  pageStart: 3,
                },
              ],
            },
          },
        ],
      },
    ]

    const map = extractKbCitationsFromMessages(messages)
    expect(lookupKbCitation(map, { fileId: 10, chunkIndex: 0 })?.filename).toBe('legacy.pdf')
    expect(lookupKbCitation(map, { kbId: 1, fileId: 5, chunkIndex: 1 })?.filename).toBe('a.pdf')
    expect(lookupKbCitation(map, { kbId: 2, fileId: 5, chunkIndex: 1 })?.filename).toBe('b.pdf')
    expect(lookupKbCitation(map, { fileId: 5, chunkIndex: 1 })).toBeUndefined()
    expect(getKbPageRange(5, 2)).toEqual({ start: 5 })
  })

  it('extracts citations from weak-model fallback searchResults payloads', () => {
    const map = extractKbCitationsFromMessages([
      {
        contentParts: [
          {
            type: 'tool-call',
            state: 'result',
            toolCallId: 'fallback-1',
            toolName: 'knowledge_base',
            args: { command: 'search', query: 'fallback query' },
            result: {
              type: 'knowledge_base',
              query: 'fallback query',
              searchResults: [
                {
                  kbId: 4,
                  kbName: 'Handbook',
                  fileId: 12,
                  filename: 'handbook.md',
                  chunkIndex: 2,
                  text: 'Fallback retrieved chunk',
                  sectionPath: 'Intro',
                  matchSource: 'hybrid',
                  score: 0.91,
                },
              ],
            },
          },
        ],
      },
    ])

    const snapshot = lookupKbCitation(map, { kbId: 4, fileId: 12, chunkIndex: 2 })
    expect(snapshot).toMatchObject({
      kbId: 4,
      kbName: 'Handbook',
      fileId: 12,
      filename: 'handbook.md',
      chunkIndex: 2,
      text: 'Fallback retrieved chunk',
      query: 'fallback query',
    })
  })
})
