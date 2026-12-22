// @vitest-environment jsdom
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import type { ByteSource } from '../../io'
import { type NodeSessionRowSqlDatabase, openNodeSessionRowDatabase } from '../../persistence/node-sqlite.test-support'
import { SqlSessionRowStore } from '../../persistence/session-row-sql'
import type { SessionMetaRecord } from '../../types'
import {
  detectChatExportFile,
  type HtmlDocumentParser,
  htmlNodeToMarkdown,
  importChatboxHtmlFile,
  importChatboxSessionFile,
  type SingleSessionImportHost,
} from './index'

const parseHtml: HtmlDocumentParser = (html) => new DOMParser().parseFromString(html, 'text/html')

function toSource(value: string | Uint8Array): ByteSource {
  const bytes = typeof value === 'string' ? strToU8(value) : value
  return {
    size: bytes.length,
    readBytes: async (offset, length) => bytes.slice(offset, offset + length),
  }
}

function createHost(db: NodeSessionRowSqlDatabase): {
  host: SingleSessionImportHost
  rows: SqlSessionRowStore
  meta: Map<string, SessionMetaRecord>
  storedResources: Map<string, Uint8Array>
  stagedResources: Map<string, Uint8Array>
} {
  const rows = new SqlSessionRowStore(db)
  const meta = new Map<string, SessionMetaRecord>()
  const stagedResources = new Map<string, Uint8Array>()
  const storedResources = new Map<string, Uint8Array>()
  const host: SingleSessionImportHost = {
    jobId: 'job-test',
    rows,
    metadata: {
      initialize: async () => {},
      getById: async (id) => meta.get(id) ?? null,
      createMany: async (records) => {
        for (const record of records) meta.set(record.id, record)
      },
    },
    resources: {
      open: async (key) => {
        const data = storedResources.get(key)
        if (!data) return null
        return {
          mimeType: 'image/png',
          contentType: 'binary',
          source: {
            size: data.length,
            readBytes: async (offset, length) => data.slice(offset, offset + length),
            close: async () => {},
          },
        }
      },
      stage: async (jobId, record) => {
        const chunks: Uint8Array[] = []
        return {
          write: async (bytes) => {
            chunks.push(bytes.slice())
          },
          close: async () => {
            const total = chunks.reduce((sum, part) => sum + part.length, 0)
            const merged = new Uint8Array(total)
            let offset = 0
            for (const part of chunks) {
              merged.set(part, offset)
              offset += part.length
            }
            stagedResources.set(`${jobId}:${record.resourceId}`, merged)
          },
          abort: async () => {
            stagedResources.delete(`${jobId}:${record.resourceId}`)
          },
        }
      },
      publish: async (jobId, resourceId) => {
        const key = `${jobId}:${resourceId}`
        const data = stagedResources.get(key)
        if (data) {
          storedResources.set(resourceId, data)
          stagedResources.delete(key)
        }
      },
      cleanup: async (jobId) => {
        for (const key of [...stagedResources.keys()]) {
          if (key.startsWith(`${jobId}:`)) stagedResources.delete(key)
        }
      },
    },
    getSettings: () =>
      ({
        defaultChatModel: { provider: 'openai', model: 'gpt-4o' },
      }) as ReturnType<NonNullable<SingleSessionImportHost['getSettings']>>,
  }
  return { host, rows, meta, storedResources, stagedResources }
}

const samplePngBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const openDbs: NodeSessionRowSqlDatabase[] = []

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close()
  }
})

describe('detectChatExportFile', () => {
  it('detects Chatbox V3 backup ZIP', async () => {
    const zip = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          format: 'chatbox-backup',
          formatVersion: 3,
          layout: 'rows',
          archiveId: 'arch-1',
          createdAt: '2026-01-01T00:00:00.000Z',
          producer: 'Chatbox',
          selection: { sessions: true, settings: true, copilots: false, credentials: false },
        })
      ),
    })
    const detected = await detectChatExportFile(toSource(Uint8Array.from(zip)), {
      fileName: 'chatbox-backup-2026.zip',
    })
    expect(detected).toEqual({
      kind: 'chatbox-backup',
      formatVersion: 3,
      selection: { sessions: true, settings: true, copilots: false, credentials: false },
    })
  })

  it('detects Chatbox V2 backup ZIP', async () => {
    const zip = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          format: 'chatbox-backup',
          formatVersion: 2,
          data: {},
          sessions: [{ id: 's1', path: 'sessions/s1/session.json' }],
          resources: [],
        })
      ),
      'sessions/s1/session.json': strToU8(JSON.stringify({ id: 's1', name: 'One', messages: [] })),
    })
    const detected = await detectChatExportFile(toSource(Uint8Array.from(zip)))
    expect(detected).toEqual({
      kind: 'chatbox-backup',
      formatVersion: 2,
      selection: { sessions: true, settings: false, copilots: false, credentials: false },
    })
  })

  it('detects DeepSeek v3 export ZIP', async () => {
    const zip = zipSync({
      'manifest.json': strToU8('{"export_format_version":3}'),
      'chat_sessions/a.json': strToU8('{}'),
      'chat_sessions/b.json': strToU8('{}'),
    })
    const detected = await detectChatExportFile(toSource(Uint8Array.from(zip)))
    expect(detected).toEqual({
      kind: 'deepseek-archive',
      conversationCount: 2,
    })
  })

  it('ignores normal user ZIP and office documents', async () => {
    const zip = zipSync({ 'hello.txt': strToU8('world') })
    expect(await detectChatExportFile(toSource(Uint8Array.from(zip)), { fileName: 'archive.zip' })).toBeNull()
    expect(await detectChatExportFile(toSource(Uint8Array.from(zip)), { fileName: 'report.docx' })).toBeNull()
  })

  it('detects Chatbox V1 backup JSON without false positives on generic JSON', async () => {
    const v1 = toSource(
      JSON.stringify({
        configVersion: 15,
        'chat-sessions-list': [{ id: 's1', name: 'Chat 1' }],
        'session:s1': { id: 's1', name: 'Chat 1', messages: [] },
      })
    )
    expect(await detectChatExportFile(v1)).toEqual({
      kind: 'chatbox-backup',
      formatVersion: 1,
      selection: { sessions: true, settings: false, copilots: false, credentials: false },
    })

    const genericSettings = toSource(JSON.stringify({ settings: { theme: 'dark', tabSize: 2 } }))
    expect(await detectChatExportFile(genericSettings)).toBeNull()
  })

  it('detects V3 extracted session JSONL and metadata files', async () => {
    const sessionLine = JSON.stringify({
      type: 'session',
      session: { id: 'sess-jsonl', name: 'RP Story', type: 'chat', activeThreadId: 't1' },
    })
    const threadLine = JSON.stringify({
      type: 'thread',
      thread: {
        sessionId: 'sess-jsonl',
        threadId: 't1',
        threadOrder: -1,
        name: null,
        createdAt: 1,
        rootMessageId: null,
        compactionPoints: [],
      },
    })
    expect(await detectChatExportFile(toSource(`\n\r\n${sessionLine}\n${threadLine}\n`))).toEqual({
      kind: 'chatbox-session-jsonl',
      sessionId: 'sess-jsonl',
      sessionName: 'RP Story',
    })

    const manifest = toSource(
      JSON.stringify({
        format: 'chatbox-backup',
        formatVersion: 3,
        layout: 'rows',
        archiveId: 'a1',
        createdAt: '2026-01-01T00:00:00.000Z',
        producer: 'Chatbox',
        selection: { sessions: true, settings: false, copilots: false, credentials: false },
      })
    )
    expect(await detectChatExportFile(manifest)).toEqual({
      kind: 'chatbox-backup-metadata',
      metadataKind: 'manifest',
      formatVersion: 3,
    })

    const resourceLine = JSON.stringify({
      type: 'resource',
      resourceId: 'picture:1',
      path: 'resources/000001.png',
      mimeType: 'image/png',
      contentType: 'binary',
      size: 12,
    })
    expect(await detectChatExportFile(toSource(`${resourceLine}\n`))).toEqual({
      kind: 'chatbox-backup-metadata',
      metadataKind: 'resources',
      formatVersion: 3,
    })
  })

  it('detects V2 extracted session.json and avoids false positives on generic JSON', async () => {
    const sessionJson = toSource(
      JSON.stringify({
        id: 'sess-v2',
        name: 'Fantasy RP',
        messages: [{ id: 'm1', role: 'user', contentParts: [{ type: 'text', text: 'Hello' }] }],
      })
    )
    expect(await detectChatExportFile(sessionJson)).toEqual({
      kind: 'chatbox-session-json',
      sessionId: 'sess-v2',
      sessionName: 'Fantasy RP',
    })

    const unrelated = toSource(
      JSON.stringify({
        id: 'req-1',
        name: 'log',
        messages: [{ role: 'user', content: 'hi' }],
      })
    )
    expect(await detectChatExportFile(unrelated)).toBeNull()
  })

  it('detects interactive, modern static, and legacy static Chatbox HTML exports', async () => {
    const interactive = toSource(
      '<!DOCTYPE html><html><head><title>Branch Chat</title></head><body><div id="chatbox-export-root"></div><script id="chatbox-export-data" type="application/json">{"messages":[],"forks":[],"threads":[]}</script></body></html>'
    )
    expect(await detectChatExportFile(interactive)).toEqual({
      kind: 'chatbox-html',
      variant: 'interactive',
      sessionName: 'Branch Chat',
    })

    const modernStatic = toSource(
      '<!DOCTYPE html><html><head><title>Static Chat</title><link rel="shortcut icon" href="https://chatboxai.app/icon.png"></head><body><div class="prose-sm"><div class="chatbox-export-message mb-4"><p class="text-green-500 text-lg"><b>USER: </b></p><p>Hi</p></div></div></body></html>'
    )
    expect(await detectChatExportFile(modernStatic)).toEqual({
      kind: 'chatbox-html',
      variant: 'static',
      sessionName: 'Static Chat',
    })

    const legacyStatic = toSource(
      '<!DOCTYPE html><html><head><title>Legacy Chat</title><link rel="shortcut icon" href="https://chatboxai.app/icon.png"></head><body><div class="prose-sm"><div class="mb-4"><p class="text-green-500 text-lg"><b>USER: </b></p><p>Hi</p></div></div></body></html>'
    )
    expect(await detectChatExportFile(legacyStatic)).toEqual({
      kind: 'chatbox-html',
      variant: 'static',
      sessionName: 'Legacy Chat',
    })

    const normalHtml = toSource(
      '<!DOCTYPE html><html><head><title>My Site</title></head><body><p>Hello</p></body></html>'
    )
    expect(await detectChatExportFile(normalHtml)).toBeNull()
  })
})

describe('importChatboxSessionFile', () => {
  it('imports V3 session JSONL and remaps session ID on conflict without overwriting', async () => {
    const db = openNodeSessionRowDatabase()
    openDbs.push(db)
    const { host, rows, meta } = createHost(db)
    const lines = [
      JSON.stringify({
        type: 'session',
        session: { id: 'rp-1', name: 'Campaign 1', type: 'chat', activeThreadId: 't1' },
      }),
      JSON.stringify({
        type: 'thread',
        thread: {
          sessionId: 'rp-1',
          threadId: 't1',
          threadOrder: -1,
          name: null,
          createdAt: 100,
          rootMessageId: 'm1',
          compactionPoints: [],
        },
      }),
      JSON.stringify({
        type: 'message',
        message: {
          sessionId: 'rp-1',
          threadId: 't1',
          messageId: 'm1',
          parentMessageId: null,
          activeChildId: 'm2',
          siblingOrder: 0,
          kind: 'message',
          createdAt: 101,
          updatedAt: 101,
          branchId: null,
          message: {
            id: 'm1',
            role: 'user',
            contentParts: [
              { type: 'text', text: 'Enter the tavern.' },
              { type: 'image', storageKey: 'picture:missing-1' },
            ],
          },
        },
      }),
      JSON.stringify({
        type: 'message',
        message: {
          sessionId: 'rp-1',
          threadId: 't1',
          messageId: 'm2',
          parentMessageId: 'm1',
          activeChildId: null,
          siblingOrder: 0,
          kind: 'message',
          createdAt: 102,
          updatedAt: 102,
          branchId: null,
          message: { id: 'm2', role: 'assistant', contentParts: [{ type: 'text', text: 'A bard plays softly.' }] },
        },
      }),
    ].join('\n')

    let nextId = 0
    const first = await importChatboxSessionFile({
      source: toSource(lines),
      kind: 'chatbox-session-jsonl',
      host,
      createId: () => `new-${++nextId}`,
    })
    expect(first).toEqual({
      sessionId: 'rp-1',
      sessionName: 'Campaign 1',
      importedMessages: 2,
      importedImages: 0,
      missingResources: 1,
      lossy: false,
      idRemapped: false,
    })

    const second = await importChatboxSessionFile({
      source: toSource(lines),
      kind: 'chatbox-session-jsonl',
      host,
      createId: () => `new-${++nextId}`,
    })
    expect(second.sessionId).toBe('new-1')
    expect(second.idRemapped).toBe(true)
    expect(second.importedMessages).toBe(2)
    expect(meta.has('rp-1')).toBe(true)
    expect(meta.has('new-1')).toBe(true)

    const loaded = await rows.readMessages({ sessionId: 'new-1', messageIds: ['m1', 'm2'] })
    expect(loaded?.messages.map((item) => item.message.id)).toEqual(['m1', 'm2'])
  })

  it('imports V2 session JSON with threads and forks and remaps conflicting ID', async () => {
    const db = openNodeSessionRowDatabase()
    openDbs.push(db)
    const { host, rows, meta } = createHost(db)
    const v2Json = JSON.stringify({
      id: 'v2-session',
      name: 'V2 Session',
      type: 'chat',
      messages: [
        { id: 'u1', role: 'user', contentParts: [{ type: 'text', text: 'Question' }] },
        { id: 'a1', role: 'assistant', contentParts: [{ type: 'text', text: 'Answer A' }] },
      ],
      threads: [
        {
          id: 'old-thread',
          name: 'Earlier Chapter',
          createdAt: 10,
          messages: [{ id: 't1', role: 'user', contentParts: [{ type: 'text', text: 'Prologue' }] }],
        },
      ],
      messageForksHash: {
        u1: {
          position: 0,
          createdAt: 20,
          lists: [
            { id: 'b0', messages: [] },
            {
              id: 'b1',
              messages: [{ id: 'a2', role: 'assistant', contentParts: [{ type: 'text', text: 'Answer B' }] }],
            },
          ],
        },
      },
    })

    let seq = 0
    const first = await importChatboxSessionFile({
      source: toSource(v2Json),
      kind: 'chatbox-session-json',
      host,
      createId: () => `gen-${++seq}`,
    })
    expect(first.sessionId).toBe('v2-session')
    expect(first.idRemapped).toBe(false)
    expect(first.importedMessages).toBe(4)

    const second = await importChatboxSessionFile({
      source: toSource(v2Json),
      kind: 'chatbox-session-json',
      host,
      createId: () => `gen-${++seq}`,
    })
    expect(second.sessionId).toBe('gen-1')
    expect(second.idRemapped).toBe(true)
    expect(meta.size).toBe(2)

    const commit = await rows.readCommit('gen-1')
    expect(commit?.record.name).toBe('V2 Session')
  })
})

describe('htmlNodeToMarkdown & importChatboxHtmlFile', () => {
  it('converts headings, emphasis, code blocks, lists, tables, and KaTeX annotations back to Markdown', () => {
    const doc = parseHtml(
      `<div>
        <h3>Title</h3>
        <p>Hello <strong>world</strong> and <em>italic</em> with <code>x = 1</code>.</p>
        <span class="katex"><math><semantics><annotation encoding="application/x-tex">E = mc^2</annotation></semantics></math></span>
        <span class="katex-display"><math><semantics><annotation encoding="application/x-tex">\\int_0^1 x dx</annotation></semantics></math></span>
        <pre><code class="language-ts">const a = 1\n</code></pre>
        <ul><li>First</li><li>Second</li></ul>
        <table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>
      </div>`
    )
    const md = htmlNodeToMarkdown(doc.body!)
    expect(md).toContain('### Title')
    expect(md).toContain('Hello **world** and *italic* with `x = 1`.')
    expect(md).toContain('$E = mc^2$')
    expect(md).toContain('$$\n\\int_0^1 x dx\n$$')
    expect(md).toContain('```ts\nconst a = 1\n```')
    expect(md).toContain('- First\n- Second')
    expect(md).toContain('| A | B |\n| --- | --- |\n| 1 | 2 |')
  })

  it('imports static HTML export with multiple threads and inline base64 image', async () => {
    const db = openNodeSessionRowDatabase()
    openDbs.push(db)
    const { host, rows, storedResources } = createHost(db)
    const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>RP Story</title><link rel="shortcut icon" href="https://chatboxai.app/icon.png"></head>
<body>
  <div class="mx-auto max-w-5xl prose bg-white">
    <h1><span>RP Story</span></h1>
    <div class="prose-sm">
      <h2>1. Chapter One</h2>
      <div class="chatbox-export-message mb-4">
        <p class="text-green-500 text-lg"><b>SYSTEM: </b></p>
        <p>You are a narrator.</p>
      </div>
      <div class="chatbox-export-message mb-4">
        <p class="text-green-500 text-lg"><b>USER: </b></p>
        <p>Look at this map:</p>
        <img src="data:image/png;base64,${samplePngBase64}" class="my-2" />
      </div>
      <hr />
      <h2>2. Chapter Two</h2>
      <div class="chatbox-export-message mb-4">
        <p class="text-green-500 text-lg"><b>USER: </b></p>
        <p>Continue the adventure.</p>
      </div>
      <div class="chatbox-export-message mb-4">
        <p class="text-blue-500 text-lg"><b>ASSISTANT: </b></p>
        <p>The door opens.</p>
        <div class="mt-2"><p class="font-semibold text-sm mb-1">Attachments:</p><ul><li>lore.txt</li></ul></div>
      </div>
      <hr />
    </div>
  </div>
</body>
</html>`

    let seq = 0
    const result = await importChatboxHtmlFile({
      source: toSource(html),
      fileName: 'RP Story.html',
      parseHtml,
      host,
      createId: () => `html-${++seq}`,
    })

    expect(result.lossy).toBe(true)
    expect(result.sessionName).toBe('RP Story')
    expect(result.importedMessages).toBe(4)
    expect(result.importedImages).toBe(1)
    expect(storedResources.size).toBe(1)

    const threadPage = await rows.readThreadSummariesPage({ sessionId: result.sessionId, limit: 10 })
    expect(threadPage?.threads.length).toBe(2)
  })

  it('imports interactive HTML export preserving branches and forks', async () => {
    const db = openNodeSessionRowDatabase()
    openDbs.push(db)
    const { host, rows } = createHost(db)
    const data = {
      messages: [
        {
          id: 'u1',
          html: '<div class="chatbox-export-message mb-4"><p class="text-green-500 text-lg"><b>USER: </b></p><p>Choose a path</p></div>',
          isSummary: false,
        },
        {
          id: 'a1',
          html: '<div class="chatbox-export-message mb-4"><p class="text-blue-500 text-lg"><b>ASSISTANT: </b></p><p>Path Left</p></div>',
          isSummary: false,
        },
        {
          id: 'a2',
          html: '<div class="chatbox-export-message mb-4"><p class="text-blue-500 text-lg"><b>ASSISTANT: </b></p><p>Path Right</p></div>',
          isSummary: false,
        },
      ],
      forks: [
        {
          id: 'u1',
          position: 0,
          lists: [
            { id: 'branch-0', messages: [] },
            { id: 'branch-1', messages: ['a2'] },
          ],
        },
      ],
      threads: [{ name: 'Main', messages: ['u1', 'a1'] }],
    }
    const html = `<!DOCTYPE html><html><head><title>Interactive RP</title></head><body><div id="chatbox-export-root"></div><script id="chatbox-export-data" type="application/json">${JSON.stringify(data)}</script></body></html>`

    let seq = 0
    const result = await importChatboxHtmlFile({
      source: toSource(html),
      parseHtml,
      host,
      createId: () => `ih-${++seq}`,
    })

    expect(result.lossy).toBe(true)
    expect(result.sessionName).toBe('Interactive RP')
    expect(result.importedMessages).toBe(3)

    const messages = await rows.readMessages({ sessionId: result.sessionId, messageIds: ['u1', 'a1', 'a2'] })
    expect(messages?.messages.length).toBe(3)
    const a2 = messages?.messages.find((item) => item.message.id === 'a2')?.message
    expect(a2?.contentParts).toEqual([{ type: 'text', text: 'Path Right' }])
  })

  it('preserves external direct-child img URLs as Markdown and avoids publishing orphan images on failure', async () => {
    const db = openNodeSessionRowDatabase()
    openDbs.push(db)
    const { host, rows, storedResources, stagedResources } = createHost(db)
    const htmlWithExternalImg = `<!DOCTYPE html><html><head><title>Ext Img</title></head><body><div class="prose-sm"><div class="chatbox-export-message mb-4"><p><b>USER: </b></p><img src="https://example.com/map.png" alt="World Map" class="my-2" /></div></div></body></html>`

    let seq = 0
    const ok = await importChatboxHtmlFile({
      source: toSource(htmlWithExternalImg),
      parseHtml,
      host,
      createId: () => `ext-${++seq}`,
    })
    const commit = await rows.readCommit(ok.sessionId)
    expect(commit?.record.name).toBe('Ext Img')
    const threadPage = await rows.readThreadSummariesPage({ sessionId: ok.sessionId, limit: 5 })
    const rootId = threadPage?.threads[0]?.rootMessageId
    const read = rootId ? await rows.readMessages({ sessionId: ok.sessionId, messageIds: [rootId] }) : null
    expect(read?.messages[0]?.message.contentParts).toEqual([
      { type: 'text', text: '![World Map](https://example.com/map.png)' },
    ])

    const failingInteractive = `<!DOCTYPE html><html><head><title>Broken</title></head><body><div id="chatbox-export-root"></div><script id="chatbox-export-data" type="application/json">${JSON.stringify(
      {
        messages: [
          {
            id: 'm1',
            html: `<div class="chatbox-export-message mb-4"><p><b>USER: </b></p><img src="data:image/png;base64,${samplePngBase64}" /></div>`,
          },
        ],
        forks: [],
        threads: [],
      }
    )}</script></body></html>`

    await expect(
      importChatboxHtmlFile({
        source: toSource(failingInteractive),
        parseHtml,
        host,
        createId: () => `fail-${++seq}`,
      })
    ).rejects.toThrow('No messages could be extracted')
    expect(storedResources.size).toBe(0)
    expect(stagedResources.size).toBe(0)
  })
})
