import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createRowTokenPlan,
  readRowContextSource,
} from '../../../../packages/chatbox-core/src/application/session/row-context'
import {
  comparableContextSource,
  contextTree,
  fullWalkStore,
  seededRandom,
} from '../../../../packages/chatbox-core/src/application/session/row-context-path.test-support'
import { IndexedDBSessionRowStore } from '../SessionRowStorage'
import { SESSION_ROW_DB_NAME } from '../session-row-idb-records'

const stores: IndexedDBSessionRowStore[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (stores.length) stores.pop()?.close()
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(SESSION_ROW_DB_NAME)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
})

async function settle<T>(work: Promise<T>): Promise<{ value?: T; error?: string }> {
  try {
    return { value: await work }
  } catch (error) {
    return { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }
  }
}

async function open(seed: number, options: Parameters<typeof contextTree>[1]) {
  const tree = contextTree(seed, options)
  const store = new IndexedDBSessionRowStore()
  stores.push(store)
  await store.writeRows(tree.snapshot)
  return { tree, store, oracle: fullWalkStore(store) }
}

it('plans and reads a long thread in one path read without relation pages', async () => {
  const { store, tree } = await open(11, { count: 3000, compactions: 1, rootSystem: true })
  await createRowTokenPlan(store, { sessionId: 's', maxContextMessageCount: 500 })
  const pages = vi.spyOn(store, 'readMessageRelationsPage')
  const transactions = vi.spyOn(IDBDatabase.prototype, 'transaction')
  const bodies = vi.spyOn(store, 'readMessages')
  const plan = await createRowTokenPlan(store, { sessionId: 's', maxContextMessageCount: 500 })
  expect(plan?.messageIds.length).toBeGreaterThan(0)
  expect(pages).not.toHaveBeenCalled()
  // Commit, thread state, path and the final commit check.
  expect(transactions.mock.calls.length).toBeLessThanOrEqual(4)
  const source = await readRowContextSource(store, {
    sessionId: 's',
    targetMessageId: tree.thread.activeLeafMessageId!,
    maxContextMessageCount: 500,
  })
  expect(pages).not.toHaveBeenCalled()
  expect(bodies.mock.calls.flatMap(([request]) => request.messageIds).length).toBeLessThanOrEqual(
    source!.candidateMessages.length + 1
  )
})

it.each(Array.from({ length: 12 }, (_, index) => index + 101))(
  'matches the paged walk on random IndexedDB tree %i',
  async (seed) => {
    const random = seededRandom(seed)
    const { store, oracle, tree } = await open(seed, {
      count: 50 + random.int(300),
      branching: random.chance(0.5) ? 0.15 : 0,
      compactions: random.int(4),
      steered: random.chance(0.4),
    })
    const projected = vi.spyOn(store, 'readContextPath')
    for (const cap of [undefined, 0, 7, 60, 500]) {
      const request = { sessionId: 's', maxContextMessageCount: cap }
      expect(await settle(createRowTokenPlan(store, request))).toEqual(
        await settle(createRowTokenPlan(oracle, request))
      )
      for (const targetMessageId of [tree.thread.activeLeafMessageId!, tree.ids[random.int(tree.ids.length)]]) {
        for (const includeTarget of [undefined, true]) {
          const context = {
            sessionId: 's',
            targetMessageId,
            includeTarget,
            maxContextMessageCount: cap,
            includeConversationIds: random.chance(0.5),
          }
          expect(await comparableContextSource(await settle(readRowContextSource(store, context)))).toEqual(
            await comparableContextSource(await settle(readRowContextSource(oracle, context)))
          )
        }
      }
    }
    const ready = await Promise.all(projected.mock.results.map((result) => result.value))
    expect(ready.every((result) => result?.status === 'ready')).toBe(true)
  }
)

it('returns path facts callers can mutate without changing the shared graph', async () => {
  const { store, oracle } = await open(21, { count: 400, compactions: 2 })
  const request = { sessionId: 's', threadId: 't', messageId: 'm399', excludeLeaf: false, expectedRevision: 1 }
  const first = await store.readContextPath(request)
  if (first?.status !== 'ready') throw new Error('path unavailable')
  expect(first.beforeTarget.sandboxSeedAttachments.length).toBeGreaterThan(0)
  first.entries[0].facts.role = 'tool'
  first.beforeTarget.sandboxSeedAttachments[0].name = 'changed'
  first.beforeTarget.fileResourceKeys.push('changed')
  const plan = { sessionId: 's', targetMessageId: 'm399', maxContextMessageCount: 50 }
  expect(await comparableContextSource({ value: await readRowContextSource(store, plan) })).toEqual(
    await comparableContextSource({ value: await readRowContextSource(oracle, plan) })
  )
  expect(await store.readContextPath(request)).not.toEqual(first)
})

it('follows commits from another window: branch switches and deleted summaries', async () => {
  const { store, oracle, tree } = await open(31, { count: 600, compactions: 3, branching: 0.1 })
  const other = new IndexedDBSessionRowStore()
  stores.push(other)
  const requests = [
    { sessionId: 's', maxContextMessageCount: 40 },
    { sessionId: 's', targetMessageId: tree.thread.activeLeafMessageId!, maxContextMessageCount: 40 },
  ]
  for (const request of requests) await readRowContextSource(store, request)
  const next = contextTree(31, { count: 600, compactions: 3, branching: 0.1 })
  // Deleting every summary row tears all compaction points and detaches their subtrees.
  const summaries = new Set(next.rows.filter((row) => row.kind === 'summary').map((row) => row.messageId))
  const kept = next.rows
    .filter((row) => !summaries.has(row.messageId))
    .map((row) => (row.activeChildId && summaries.has(row.activeChildId) ? { ...row, activeChildId: null } : row))
  for (const row of kept) if (row.parentMessageId && summaries.has(row.parentMessageId)) row.parentMessageId = null
  const rows = kept.filter((row) => row.parentMessageId !== null || row.messageId === 'm0')
  const ids = new Set(rows.map((row) => row.messageId))
  const byId = new Map(rows.map((row) => [row.messageId, row]))
  for (const row of rows) if (row.activeChildId && !ids.has(row.activeChildId)) row.activeChildId = null
  const reachable = (id: string): boolean => {
    for (let at: string | null = id; at; at = byId.get(at)?.parentMessageId ?? null) if (at === 'm0') return true
    return false
  }
  const valid = rows.filter((row) => reachable(row.messageId))
  let leaf = 'm0'
  for (let at: string | null = 'm0'; at; at = byId.get(at)!.activeChildId) leaf = at
  await other.writeRows(
    {
      ...next.snapshot,
      revision: 2,
      rows: {
        ...next.snapshot.rows,
        threads: [{ ...next.thread, activeLeafMessageId: leaf }],
        messages: valid,
      },
    },
    1
  )
  for (const request of [...requests.slice(0, 1), { sessionId: 's', targetMessageId: leaf, includeTarget: true }]) {
    const actual = await settle(readRowContextSource(store, request))
    expect(await comparableContextSource(actual)).toEqual(
      await comparableContextSource(await settle(readRowContextSource(oracle, request)))
    )
    expect(actual.value?.revision).toBe(2)
    expect(actual.value?.mode).toBe('full-path')
  }
  // Switch a branch point to another child.
  const children = new Map<string, string[]>()
  for (const row of valid)
    if (row.parentMessageId)
      children.set(row.parentMessageId, [...(children.get(row.parentMessageId) ?? []), row.messageId])
  const [pivot, options] = [...children].find(([id, list]) => list.length > 1 && byId.get(id)!.activeChildId)!
  const switched = valid.map((row) =>
    row.messageId === pivot ? { ...row, activeChildId: options.find((id) => id !== row.activeChildId)! } : row
  )
  const switchedById = new Map(switched.map((row) => [row.messageId, row]))
  let switchedLeaf = 'm0'
  for (let at: string | null = 'm0'; at; at = switchedById.get(at)!.activeChildId) switchedLeaf = at
  expect(switchedLeaf).not.toBe(leaf)
  await other.writeRows(
    {
      ...next.snapshot,
      revision: 3,
      rows: {
        ...next.snapshot.rows,
        threads: [{ ...next.thread, activeLeafMessageId: switchedLeaf }],
        messages: switched,
      },
    },
    2
  )
  for (const request of [requests[0], { sessionId: 's', targetMessageId: leaf, maxContextMessageCount: 10 }]) {
    const actual = await settle(readRowContextSource(store, request))
    expect(await comparableContextSource(actual)).toEqual(
      await comparableContextSource(await settle(readRowContextSource(oracle, request)))
    )
    expect(actual.value?.revision).toBe(3)
  }
  const plan = await createRowTokenPlan(store, { sessionId: 's' })
  expect(plan?.messageIds.at(-1)).toBe(switchedLeaf)
})
