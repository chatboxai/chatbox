import { describe, expect, it } from 'vitest'
import type { CompactionPoint } from '../types/session'
import { ContextPathIndex, contextPathIndexStats, fingerprintPathIds } from './context-path-index'
import { type ContextWindowRequest, selectContextWindow } from './context-window'
import { link, oracleContext, random, randomMessage, type TestMessage } from './context-window.test-support'
import { type ThreadLink, ThreadLinks } from './thread-links'

interface Tree {
  root: string | null
  links: Map<string, ThreadLink>
}

/** A random tree: each message hangs below a random earlier one; every parent selects one child. */
function randomTree(seed: number, size: number): Tree {
  const rng = random(seed)
  const messages: TestMessage[] = []
  const parents = new Map<string, string | null>()
  for (let index = 0; index < size; index++) {
    const message = randomMessage(rng, `m${index}`)
    messages.push(message)
    // Mostly a long chain with occasional branches, as real threads are.
    const parent = index === 0 ? null : rng.chance(0.8) ? messages[index - 1].id : rng.pick(messages.slice(0, index)).id
    parents.set(message.id, parent)
  }
  const children = new Map<string, string[]>()
  for (const [id, parent] of parents) if (parent) children.set(parent, [...(children.get(parent) ?? []), id])
  const links = new Map<string, ThreadLink>()
  messages.forEach((message) => {
    const options = children.get(message.id) ?? []
    const active = options.length ? rng.pick(options) : null
    const siblings = children.get(parents.get(message.id) ?? '') ?? []
    links.set(
      message.id,
      link(message, parents.get(message.id) ?? null, active, Math.max(0, siblings.indexOf(message.id)))
    )
  })
  return { root: messages[0]?.id ?? null, links }
}

function pathTo(tree: Tree, id: string): ThreadLink[] {
  const path: ThreadLink[] = []
  for (let cursor: string | null = id; cursor !== null; ) {
    const row: ThreadLink = tree.links.get(cursor)!
    path.unshift(row)
    cursor = row.parentMessageId
  }
  return path
}

function selectedPath(tree: Tree): ThreadLink[] {
  const path: ThreadLink[] = []
  for (let id = tree.root; id !== null; ) {
    const row: ThreadLink = tree.links.get(id)!
    path.push(row)
    id = row.activeChildId
  }
  return path
}

function randomPoints(rng: ReturnType<typeof random>, ids: string[]): CompactionPoint[] {
  const points: CompactionPoint[] = []
  const count = rng.int(4)
  for (let index = 0; index < count && ids.length > 1; index++) {
    const boundary = rng.pick(ids)
    const summary = rng.chance(0.85) ? ids[Math.min(ids.length - 1, ids.indexOf(boundary) + 1)] : rng.pick(ids)
    points.push({ boundaryMessageId: boundary, summaryMessageId: summary, createdAt: rng.int(10) })
  }
  return points
}

/** Compares the bounded read with today's whole-path computation for one request. */
function expectSameContext(
  index: ContextPathIndex,
  tree: Tree,
  leafId: string,
  request: Omit<ContextWindowRequest, 'leafId'>
) {
  const outcome = selectContextWindow(index, { ...request, leafId })
  const onPath = index.depthOf(leafId) !== undefined
  const path = pathTo(tree, leafId)
  const expected = oracleContext(path, request)
  if (!onPath) {
    expect(outcome).toEqual({ status: 'unavailable', reason: 'target-off-path' })
    return outcome
  }
  if (expected.reordered) {
    // Legacy steered records: the explicit narrow fallback, never a silently different window.
    expect(outcome).toEqual({ status: 'unavailable', reason: 'legacy-steering' })
    return outcome
  }
  expect(outcome.status).toBe('ready')
  if (outcome.status !== 'ready') return outcome
  const id = (depth: number) => index.rowAt(depth).messageId
  expect(outcome.selection.point).toEqual(expected.point)
  expect(outcome.selection.selected.map(id)).toEqual(expected.selected)
  expect(outcome.selection.candidates.map(id)).toEqual(expected.candidates)
  if (!request.leafComplete) expect(outcome.selection.canManualCompact).toBe(expected.canManualCompact)
  const { sandboxSeedAttachments, fileResourceKeys, ...light } = expected.beforeTarget
  const actual = outcome.selection.beforeTarget
  expect({ ...actual, sandboxSeedAttachments: undefined, fileResourceKeys: undefined }).toEqual({
    ...light,
    sandboxSeedAttachments: undefined,
    fileResourceKeys: undefined,
  })
  if (request.pathResources) {
    expect(actual.sandboxSeedAttachments).toEqual(sandboxSeedAttachments)
    expect(actual.fileResourceKeys).toEqual(fileResourceKeys)
  } else {
    expect(actual.sandboxSeedAttachments).toEqual([])
    expect(actual.fileResourceKeys).toEqual([])
  }
  return outcome
}

const CAPS = [undefined, 0, 1, 2, 3, 5, 8, 20, 500, Number.MAX_SAFE_INTEGER]

describe('bounded context window (differential against the whole-path selector)', () => {
  it('matches the whole-path selection on randomized trees, targets and caps', () => {
    let ready = 0
    for (let seed = 1; seed <= 300; seed++) {
      const rng = random(seed * 7919)
      const tree = randomTree(seed, 1 + rng.int(60))
      const index = ContextPathIndex.build(tree.root, (id) => tree.links.get(id))!
      const ids = [...tree.links.keys()]
      const points = randomPoints(rng, ids)
      const selected = selectedPath(tree)
      for (let round = 0; round < 6; round++) {
        const asTarget = rng.chance(0.6)
        const leafId = asTarget ? rng.pick(ids) : selected.at(-1)!.messageId
        const includeLeaf = !asTarget || rng.chance(0.4)
        const outcome = expectSameContext(index, tree, leafId, {
          isTarget: asTarget,
          includeLeaf,
          leafComplete: asTarget && includeLeaf && rng.chance(0.7),
          compactionPoints: points,
          maxContextMessageCount: rng.pick(CAPS),
          reserveCurrentInput: rng.chance(0.5),
          pathResources: rng.chance(0.5),
        })
        if (outcome.status === 'ready') ready++
      }
    }
    expect(ready).toBeGreaterThan(800)
  })

  it('applies the latest-createdAt point, not the nearest one to the leaf', () => {
    const messages: TestMessage[] = Array.from({ length: 12 }, (_, index) => ({
      id: `m${index}`,
      role: index % 2 ? 'assistant' : 'user',
      contentParts: [{ type: 'text', text: `m${index}` }],
      ...(index === 3 || index === 8 ? { isSummary: true } : {}),
    }))
    const links = new Map(
      messages.map((m, i) => [m.id, link(m, messages[i - 1]?.id ?? null, messages[i + 1]?.id ?? null)])
    )
    const tree = { root: 'm0', links }
    const index = ContextPathIndex.build('m0', (id) => links.get(id))!
    const points: CompactionPoint[] = [
      // Nearest to the leaf, but older.
      { boundaryMessageId: 'm7', summaryMessageId: 'm8', createdAt: 5 },
      // Deeper in the path, but the latest.
      { boundaryMessageId: 'm2', summaryMessageId: 'm3', createdAt: 9 },
    ]
    for (const maxContextMessageCount of [undefined, 2, 500]) {
      const outcome = expectSameContext(index, tree, 'm11', {
        isTarget: false,
        includeLeaf: true,
        leafComplete: false,
        compactionPoints: points,
        maxContextMessageCount,
        reserveCurrentInput: true,
        pathResources: false,
      })
      expect(outcome.status === 'ready' && outcome.selection.point?.summaryMessageId).toBe('m3')
    }
  })

  it('keeps an eligible leading system message and the 500-style sticky window', () => {
    const messages: TestMessage[] = [
      { id: 'sys', role: 'system', contentParts: [{ type: 'text', text: 'system' }] },
      ...Array.from({ length: 1400 }, (_, index) => ({
        id: `m${index}`,
        role: (index % 2 ? 'assistant' : 'user') as 'assistant' | 'user',
        contentParts: [{ type: 'text' as const, text: `m${index}` }],
        ...(index % 97 === 5 ? { error: 'failed' } : {}),
      })),
    ]
    const links = new Map(
      messages.map((m, i) => [m.id, link(m, messages[i - 1]?.id ?? null, messages[i + 1]?.id ?? null)])
    )
    const tree = { root: 'sys', links }
    const index = ContextPathIndex.build('sys', (id) => links.get(id))!
    for (const cap of [500, 499, 37]) {
      const outcome = expectSameContext(index, tree, 'm1399', {
        isTarget: true,
        includeLeaf: false,
        leafComplete: false,
        compactionPoints: [],
        maxContextMessageCount: cap,
        reserveCurrentInput: false,
        pathResources: false,
      })
      expect(outcome.status).toBe('ready')
      if (outcome.status !== 'ready') continue
      expect(index.rowAt(outcome.selection.selected[0]).messageId).toBe('sys')
      // Only the window (and the error rows inside it) is visited, never the whole path.
      expect(outcome.selection.rowsRead).toBeLessThan(cap + 40)
    }
  })
})

describe('selected-path index maintenance', () => {
  function chain(length: number, prefix = 'm'): ThreadLink[] {
    const messages: TestMessage[] = Array.from({ length }, (_, index) => ({
      id: `${prefix}${index}`,
      role: index % 2 ? 'assistant' : 'user',
      contentParts: [{ type: 'text', text: `${prefix}${index}` }],
    }))
    return messages.map((m, i) => link(m, messages[i - 1]?.id ?? null, messages[i + 1]?.id ?? null))
  }

  function expectSameIndex(actual: ContextPathIndex | null, expected: ContextPathIndex | null) {
    expect(Boolean(actual)).toBe(Boolean(expected))
    if (!actual || !expected) return
    expect(actual.length).toBe(expected.length)
    for (let depth = 0; depth < expected.length; depth++) {
      expect(actual.rowAt(depth).messageId).toBe(expected.rowAt(depth).messageId)
      expect(actual.statsAt(depth)).toEqual(expected.statsAt(depth))
    }
  }

  it('advances appends and leaf updates without rebuilding, and older snapshots stay unchanged', () => {
    let graph = ThreadLinks.from('s', chain(30))
    const first = graph.pathIndex('m0')!
    const firstIds = Array.from({ length: first.length }, (_, d) => first.rowAt(d).messageId)
    const builds = contextPathIndexStats.builds
    let leaf = 'm29'
    for (let step = 0; step < 300; step++) {
      const old = graph.get(leaf)!
      const next = link(
        {
          id: `n${step}`,
          role: step % 2 ? 'assistant' : 'user',
          contentParts: [{ type: 'text', text: 'x' }],
          generating: true,
        },
        leaf,
        null
      )
      graph = graph.withChanges([{ ...old, activeChildId: next.messageId }, next])
      // Streaming settles the new leaf: a facts change at the end of the path.
      graph = graph.withChanges([
        { ...graph.get(next.messageId)!, status: 'settled', facts: { ...next.facts, contextEligible: true } },
      ])
      leaf = next.messageId
    }
    expect(contextPathIndexStats.builds).toBe(builds)
    const advanced = graph.pathIndex('m0')
    expectSameIndex(advanced, ThreadLinks.from('s', [...graph.values()]).pathIndex('m0'))
    expect(Array.from({ length: first.length }, (_, d) => first.rowAt(d).messageId)).toEqual(firstIds)
    expect(advanced!.fingerprint()).toBe(
      fingerprintPathIds(Array.from({ length: advanced!.length }, (_, d) => advanced!.rowAt(d).messageId))
    )
  })

  it('drops the index on a selection change, a deletion on the path or a base facts change', () => {
    const rows = chain(200)
    const branch = link({ id: 'b0', role: 'assistant', contentParts: [{ type: 'text', text: 'b' }] }, 'm10', null, 1)
    const graph = ThreadLinks.from('s', [...rows, branch])
    graph.pathIndex('m0')
    const builds = contextPathIndexStats.builds
    // Off-path changes keep the index.
    const offPath = graph.withChanges([{ ...branch, updatedAt: 9 }])
    const kept = offPath.pathIndex('m0')
    expect(contextPathIndexStats.builds).toBe(builds)
    expectSameIndex(kept, ThreadLinks.from('s', [...offPath.values()]).pathIndex('m0'))
    // A row change the index does not read keeps it too.
    const reordered = graph.withChanges([{ ...graph.get('m5')!, siblingOrder: 3 }])
    reordered.pathIndex('m0')
    expect(contextPathIndexStats.builds).toBe(builds + 1)
    const cases = [
      graph.withChanges([{ ...graph.get('m10')!, activeChildId: 'b0' }]),
      graph.withChanges([], ['m199']),
      graph.withChanges([{ ...graph.get('m3')!, facts: { ...graph.get('m3')!.facts, hasError: true } }]),
    ]
    for (const changed of cases) {
      const before = contextPathIndexStats.builds
      expectSameIndex(changed.pathIndex('m0'), ThreadLinks.from('s', [...changed.values()]).pathIndex('m0'))
      expect(contextPathIndexStats.builds).toBe(before + 2)
    }
  })

  it('stays equal to a fresh build across random mutation sequences', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rng = random(seed)
      let graph = ThreadLinks.from('s', chain(5 + rng.int(80)))
      graph.pathIndex('m0')
      let counter = 0
      for (let step = 0; step < 40; step++) {
        const path = Array.from(graph.values()).filter((row) => graph.isOnPath(row.messageId, 'm0'))
        const leaf = path.find((row) => row.activeChildId === null)!
        const kind = rng.int(5)
        if (kind === 0 || kind === 1) {
          const rows = []
          let parent = leaf.messageId
          const count = 1 + rng.int(3)
          for (let index = 0; index < count; index++) {
            const id = `x${seed}-${counter++}`
            rows.push(link(randomMessage(rng, id), parent, null))
            if (index > 0) rows[index - 1] = { ...rows[index - 1], activeChildId: id }
            parent = id
          }
          graph = graph.withChanges([{ ...leaf, activeChildId: rows[0].messageId }, ...rows])
        } else if (kind === 2) {
          const row = rng.pick(path)
          graph = graph.withChanges([{ ...row, facts: { ...row.facts, hasError: !row.facts.hasError } }])
        } else if (kind === 3 && path.length > 2) {
          const row = rng.pick(path.slice(0, -1))
          const id = `y${seed}-${counter++}`
          const fork = link(randomMessage(rng, id), row.messageId, null, 9)
          graph = graph.withChanges([fork, ...(rng.chance(0.5) ? [{ ...row, activeChildId: id }] : [])])
        } else if (path.length > 3 && graph.children(path.at(-1)!.messageId).length === 0) {
          const tail = path.at(-1)!
          const parent = graph.get(tail.parentMessageId!)!
          graph = graph.withChanges([{ ...parent, activeChildId: null }], [tail.messageId])
        }
        expectSameIndex(graph.pathIndex('m0'), ThreadLinks.from('s', [...graph.values()]).pathIndex('m0'))
      }
    }
  })
})
