import { appendFileSync } from 'node:fs'
import { RowBackedSessionRepository } from '../../application/session/RowBackedSessionRepository'
import { readRowContextSource } from '../../application/session/row-context'
import { SessionRowWriteQueue } from '../../application/session/SessionRowWriteQueue'
import { InMemorySessionRecordStore } from '../../persistence/memory-session-record-store'
import { contextPathIndexStats } from '../../session/context-path-index'
import type { Message } from '../../types'
import type { SessionContextWindowRead } from '../session-row-relations'
import type { SessionRowStorePort } from '../session-row-store'

/**
 * Context-read benchmark (opt-in, `CONTEXT_WINDOW_BENCH=<output.jsonl>`): whole-path read vs
 * bounded read, cold (fresh store over the same data) and warm (after a send), per length.
 */
export interface ContextWindowBenchAdapter {
  label: string
  /** A store over fresh, empty storage. */
  create(): Promise<SessionRowStorePort>
  /** A new store instance over the same storage, as after an app restart (cold caches). */
  reopen?(store: SessionRowStorePort): Promise<SessionRowStorePort>
  storageReads?(): number
}

const text = (id: string, role: Message['role'], extra: Partial<Message> = {}): Message => ({
  id,
  role,
  contentParts: [{ type: 'text', text: `${id} ${'lorem ipsum '.repeat(8)}` }],
  timestamp: 1,
  ...extra,
})

function repository(rows: SessionRowStorePort) {
  return new RowBackedSessionRepository({
    records: new InMemorySessionRecordStore(),
    rows,
    writes: new SessionRowWriteQueue((_id, operation) => operation()),
  })
}

interface Measurement {
  ms: number
  storageReads: number
  indexRowsBuilt: number
  windowRowsRead: number | null
  bounded: boolean
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

export async function runContextWindowBenchmark(
  adapter: ContextWindowBenchAdapter,
  output: string,
  lengths: number[] = [1000, 5000, 12000],
  runs = 7
) {
  for (const length of lengths) {
    for (const scenario of [
      { name: 'cap500', cap: 500, compactAt: undefined },
      { name: 'cap20', cap: 20, compactAt: undefined },
      { name: 'compaction+cap500', cap: 500, compactAt: length - 300 },
    ]) {
      let rows = await adapter.create()
      await rows.initialize()
      const messages = [text('sys', 'system')]
      for (let index = 0; index < length; index++) messages.push(text(`m${index}`, index % 2 ? 'assistant' : 'user'))
      let repo = repository(rows)
      await repo.createSessionRows({ id: 's', name: 'S' }, messages)
      if (scenario.compactAt !== undefined)
        await repo.executeSessionCommand('s', {
          type: 'structure',
          operation: {
            action: 'compaction-commit',
            threadId: 's',
            summary: text('summary', 'assistant', { isSummary: true }),
            coverage: { kind: 'conversation', boundaryMessageId: `m${scenario.compactAt}` },
            pathMessageIds: [],
            createdAt: 5,
          },
        })
      let sends = 0
      const send = async () => {
        const id = sends++
        await repo.executeSessionCommand('s', { type: 'append', messages: [text(`u${id}`, 'user')] })
        await repo.executeSessionCommand('s', {
          type: 'append',
          messages: [text(`r${id}`, 'assistant', { generating: true })],
        })
        return `r${id}`
      }
      const windows: SessionContextWindowRead[] = []
      const watch = (store: SessionRowStorePort) => {
        const original = store.readContextWindow?.bind(store)
        if (original)
          store.readContextWindow = async (request) => {
            const read = await original(request)
            if (read) windows.push(read)
            return read
          }
      }
      watch(rows)
      const measure = async (work: () => Promise<unknown>): Promise<Measurement> => {
        const reads = adapter.storageReads?.() ?? 0
        const builds = contextPathIndexStats.builtRows
        const windowCount = windows.length
        const started = performance.now()
        await work()
        const ms = performance.now() - started
        const window = windows.slice(windowCount).find((read) => read.status === 'ready')
        return {
          ms,
          storageReads: (adapter.storageReads?.() ?? 0) - reads,
          indexRowsBuilt: contextPathIndexStats.builtRows - builds,
          windowRowsRead: window?.status === 'ready' ? window.window.rowsRead : null,
          bounded: Boolean(window),
        }
      }
      const request = (target: string) => ({
        sessionId: 's',
        targetMessageId: target,
        maxContextMessageCount: scenario.cap,
      })
      // Whole-path read (today's walk, including the path's resource union), measured warm.
      let target = await send()
      await readRowContextSource(rows, { ...request(target), includePathMessageIds: true })
      const whole: Measurement[] = []
      for (let run = 0; run < runs; run++)
        whole.push(await measure(() => readRowContextSource(rows, { ...request(target), includePathMessageIds: true })))
      // Sends read through the repository: the session library first, then the bounded window.
      const read = (id: string) => repo.getSessionContextSource(request(id))
      // Cold bounded read: a fresh store instance over the same data (graph and index not resident).
      let cold: Measurement | null = null
      if (adapter.reopen) {
        rows = await adapter.reopen(rows)
        await rows.initialize()
        watch(rows)
        repo = repository(rows)
        cold = await measure(() => read(target))
      }
      // Warm bounded reads: each after a send (two appends), as consecutive sends do.
      const warm: Measurement[] = []
      await read(target)
      for (let run = 0; run < runs; run++) {
        target = await send()
        warm.push(await measure(() => read(target)))
      }
      const summary = (values: Measurement[]) => ({
        medianMs: Number(median(values.map((value) => value.ms)).toFixed(3)),
        storageReads: median(values.map((value) => value.storageReads)),
        indexRowsBuilt: Math.max(...values.map((value) => value.indexRowsBuilt)),
        windowRowsRead: values[0]?.windowRowsRead ?? null,
        bounded: values.every((value) => value.bounded),
      })
      const record = {
        adapter: adapter.label,
        length,
        scenario: scenario.name,
        runs,
        wholePath: summary(whole),
        cold: cold && { ...cold, ms: Number(cold.ms.toFixed(3)) },
        warm: summary(warm),
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
      }
      appendFileSync(output, `${JSON.stringify(record)}\n`)
    }
  }
}
