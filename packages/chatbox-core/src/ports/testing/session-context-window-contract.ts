import { MESSAGE_ERROR_CODES } from '@shared/models/errors'
import { type ContextSelectionEntry, selectContextEntries } from '@shared/context/builder'
import { describe, expect, it, vi } from 'vitest'
import { RowBackedSessionRepository } from '../../application/session/RowBackedSessionRepository'
import {
  createRowTokenPlan,
  readRowContextPlan,
  readRowContextSource,
  resolveRowContextErrors,
} from '../../application/session/row-context'
import { SessionRowWriteQueue } from '../../application/session/SessionRowWriteQueue'
import { InMemorySessionRecordStore } from '../../persistence/memory-session-record-store'
import { contextPathIndexStats } from '../../session/context-path-index'
import { sessionFileResources } from '../../session/resource-library'
import type { Message } from '../../types'
import type { SessionContextRequest, SessionContextSource } from '../session-context-source'
import type { SessionContextWindowRead } from '../session-row-relations'
import type { SessionRowStorePort } from '../session-row-store'

/**
 * Bounded context reads, run against every row-store adapter: the window must equal the
 * whole-path read for every mutation kind, and a warm send must not read the whole path.
 */
export interface SessionContextWindowHarness {
  rows: SessionRowStorePort
  /** Whether the store keeps a resident graph whose index advances across committed writes. */
  residentGraph: boolean
  /** Storage reads (SQL rows, IndexedDB requests) issued so far, when the adapter can count them. */
  storageReads?: () => number
}
export type SessionContextWindowContractFactory = () =>
  | SessionContextWindowHarness
  | Promise<SessionContextWindowHarness>

type Repository = RowBackedSessionRepository

const text = (id: string, role: Message['role'], extra: Partial<Message> = {}): Message => ({
  id,
  role,
  contentParts: [{ type: 'text', text: `${id} body` }],
  timestamp: 1,
  ...extra,
})

function conversation(length: number, options: { system?: boolean; errorsEvery?: number; files?: boolean } = {}) {
  const messages: Message[] = options.system ? [text('sys', 'system')] : []
  for (let index = 0; index < length; index++)
    messages.push(
      text(`m${index}`, index % 2 ? 'assistant' : 'user', {
        ...(options.errorsEvery && index % options.errorsEvery === 3 ? { error: 'failed' } : {}),
        ...(options.files && index % 50 === 0
          ? { files: [{ id: `f${index}`, name: `f${index}.txt`, fileType: 'text/plain', storageKey: `file:${index}` }] }
          : {}),
      })
    )
  return messages
}

async function setup(factory: SessionContextWindowContractFactory) {
  const harness = await factory()
  await harness.rows.initialize()
  const repository = new RowBackedSessionRepository({
    records: new InMemorySessionRecordStore(),
    rows: harness.rows,
    writes: new SessionRowWriteQueue((_id, operation) => operation()),
  })
  const windows: SessionContextWindowRead[] = []
  const original = harness.rows.readContextWindow?.bind(harness.rows)
  if (original)
    harness.rows.readContextWindow = async (request) => {
      const read = await original(request)
      if (read) windows.push(read)
      return read
    }
  return { ...harness, repository, windows }
}

/** Today's whole-path token plan, from the unchanged path read. */
async function oracleTokenPlan(
  rows: SessionRowStorePort,
  request: { sessionId: string; maxContextMessageCount?: number }
) {
  const plan = await readRowContextPlan(rows, request)
  if (!plan) return null
  const { entries } = await resolveRowContextErrors(rows, plan)
  const draft: ContextSelectionEntry = { id: 'token-draft', role: 'user' }
  const options = {
    compactionPoints: plan.thread.compactionPoints,
    maxContextMessageCount: request.maxContextMessageCount,
  }
  const selected = selectContextEntries<ContextSelectionEntry>([...entries, draft], options).filter(
    (entry) => entry !== draft
  )
  const full = selectContextEntries(entries, { compactionPoints: plan.thread.compactionPoints })
  return {
    messageIds: selected.map((entry) => entry.id),
    projectionEntries: selected.map(({ role, isSummary }) => ({ role, isSummary })),
    canManualCompact: full.some((entry) => !entry.isSummary && entry.role !== 'system'),
  }
}

function comparable(source: SessionContextSource | null) {
  if (!source) return null
  const { sandboxSeedAttachments: _seeds, fileResourceKeys: _keys, ...facts } = source.beforeTarget
  return {
    revision: source.revision,
    header: source.header,
    thread: source.thread,
    candidates: source.candidateMessages.map((message) => message.id),
    target: source.targetMessage?.id,
    mode: source.mode,
    point: source.effectiveCompactionPoint,
    facts,
  }
}

/** Asserts the bounded read equals the whole-path read; returns whether the bounded read answered. */
async function expectSameAsWholePath(
  context: Awaited<ReturnType<typeof setup>>,
  request: SessionContextRequest
): Promise<boolean> {
  const before = context.windows.length
  const bounded = await readRowContextSource(context.rows, request)
  const used = context.windows.slice(before).some((read) => read.status === 'ready')
  const whole = await readRowContextSource(context.rows, { ...request, includePathMessageIds: true })
  expect(comparable(bounded)).toEqual(comparable(whole))
  if (used) {
    expect(bounded?.pathMessageIds).toBeUndefined()
    expect(bounded?.beforeTarget.sandboxSeedAttachments).toEqual(whole?.beforeTarget.sandboxSeedAttachments)
    expect(bounded?.beforeTarget.fileResourceKeys).toEqual(whole?.beforeTarget.fileResourceKeys)
  }
  if (!request.targetMessageId) {
    const plan = await createRowTokenPlan(context.rows, request)
    const oracle = await oracleTokenPlan(context.rows, request)
    expect(
      plan && {
        messageIds: plan.messageIds,
        projectionEntries: plan.projectionEntries,
        canManualCompact: plan.canManualCompact,
      }
    ).toEqual(oracle)
  }
  return used
}

async function expectAllRequests(context: Awaited<ReturnType<typeof setup>>, sessionId: string, targetId?: string) {
  let used = 0
  for (const maxContextMessageCount of [undefined, 0, 2, 5, 500]) {
    for (const reserveCurrentInput of [false, true]) {
      used += Number(await expectSameAsWholePath(context, { sessionId, maxContextMessageCount, reserveCurrentInput }))
      if (targetId)
        for (const includeTarget of [false, true])
          used += Number(
            await expectSameAsWholePath(context, {
              sessionId,
              targetMessageId: targetId,
              includeTarget,
              maxContextMessageCount,
              reserveCurrentInput,
            })
          )
    }
  }
  return used
}

async function send(
  repository: Repository,
  sessionId: string,
  index: number,
  settle: 'stop' | 'error' | 'none' = 'stop'
) {
  const user = text(`u${index}`, 'user')
  const reply = text(`r${index}`, 'assistant', { generating: true })
  await repository.executeSessionCommand(sessionId, { type: 'append', messages: [user] })
  await repository.executeSessionCommand(sessionId, { type: 'append', messages: [reply] })
  if (settle !== 'none')
    await repository.executeSessionCommand(sessionId, {
      type: 'update',
      messageId: reply.id,
      updater: (current) => ({
        ...current!,
        generating: false,
        ...(settle === 'error' ? { error: 'failed' } : { finishReason: 'stop' }),
      }),
    })
  return reply.id
}

async function compact(
  repository: Repository,
  sessionId: string,
  boundaryMessageId: string,
  id: string,
  createdAt: number
) {
  await repository.executeSessionCommand(sessionId, {
    type: 'structure',
    operation: {
      action: 'compaction-commit',
      threadId: sessionId,
      summary: text(id, 'assistant', { isSummary: true }),
      coverage: { kind: 'conversation', boundaryMessageId },
      pathMessageIds: [],
      createdAt,
    },
  })
}

export function describeSessionContextWindowContract(label: string, factory: SessionContextWindowContractFactory) {
  describe(`bounded context window (${label})`, () => {
    it('answers sends, streaming and errors from the window and equals the whole-path read', async () => {
      const context = await setup(factory)
      await context.repository.createSessionRows(
        { id: 's', name: 'S' },
        conversation(41, { system: true, errorsEvery: 7 })
      )
      let used = await expectAllRequests(context, 's')
      for (let step = 0; step < 6; step++) {
        const reply = await send(context.repository, 's', step, step === 2 ? 'error' : step === 4 ? 'none' : 'stop')
        used += await expectAllRequests(context, 's', reply)
      }
      expect(used).toBeGreaterThan(100)
    })

    it('keeps completed tool work from a quota-interrupted reply in the bounded window', async () => {
      const context = await setup(factory)
      const interrupted = text('interrupted', 'assistant', {
        generating: false,
        errorCode: MESSAGE_ERROR_CODES.CHATBOX_AI_QUOTA_EXHAUSTED,
        contentParts: [
          {
            type: 'tool-call',
            state: 'result',
            toolCallId: 'read-result',
            toolName: 'read_file',
            args: {},
            result: { content: 'completed work' },
          },
        ],
      })
      await context.repository.createSessionRows({ id: 's', name: 'S' }, [
        text('original', 'user'),
        text('interrupted', 'assistant', { generating: true }),
      ])
      expect(await expectSameAsWholePath(context, { sessionId: 's' })).toBe(true)
      await context.repository.executeSessionCommand('s', {
        type: 'update',
        messageId: interrupted.id,
        updater: () => interrupted,
      })
      await context.repository.executeSessionCommand('s', { type: 'append', messages: [text('next', 'user')] })

      const request = { sessionId: 's', maxContextMessageCount: 1 }
      expect(await expectSameAsWholePath(context, request)).toBe(true)
      const source = await readRowContextSource(context.rows, request)
      expect(source?.candidateMessages.map((message) => message.id)).toEqual(['interrupted', 'next'])
      expect(source?.candidateMessages[0].contentParts).toEqual(interrupted.contentParts)
      const plan = await createRowTokenPlan(context.rows, { ...request, maxContextMessageCount: 2 })
      expect(plan?.messageIds).toEqual(['interrupted', 'next'])
    })

    it('applies the latest-createdAt compaction point and follows edits, regenerations and branch switches', async () => {
      const context = await setup(factory)
      await context.repository.createSessionRows({ id: 's', name: 'S' }, conversation(60, { system: true }))
      // The later compaction (nearer the leaf) is older by createdAt than the earlier one.
      await compact(context.repository, 's', 'm19', 'sum-a', 900)
      await compact(context.repository, 's', 'm45', 'sum-b', 100)
      await expectAllRequests(context, 's')
      const window = context.windows.filter((read) => read.status === 'ready').at(-1)
      expect(window?.status === 'ready' && window.window.compactionPoint?.summaryMessageId).toBe('sum-a')

      const reply = await send(context.repository, 's', 1)
      await expectAllRequests(context, 's', reply)
      // Regenerate an older reply: a new branch is selected.
      await context.repository.executeSessionCommand('s', {
        type: 'structure',
        operation: {
          action: 'message-retry',
          messageId: 'm51',
          reply: text('m51-b', 'assistant'),
          identity: { seedListId: 'seed', storedListId: 'original', newListId: 'alternative', createdAt: 2 },
        },
      })
      await expectAllRequests(context, 's', 'm51-b')
      // A historical target on the other branch reads its own ancestors (whole-path fallback).
      const before = context.windows.length
      await expectSameAsWholePath(context, { sessionId: 's', targetMessageId: reply, maxContextMessageCount: 3 })
      expect(context.windows.slice(before).map((read) => read.status === 'unavailable' && read.reason)).toEqual([
        'target-off-path',
      ])
      // Switch back to the original branch.
      await context.repository.executeSessionCommand('s', {
        type: 'structure',
        operation: { action: 'fork-switch', pivotId: 'm50', target: 'prev' },
      })
      await expectAllRequests(context, 's', reply)
      // Edit an old message (facts change deep in the path) and remove one.
      await context.repository.executeSessionCommand('s', {
        type: 'update',
        messageId: 'm30',
        updater: (current) => ({ ...current!, error: 'failed' }),
      })
      await expectAllRequests(context, 's')
      await context.repository.executeSessionCommand('s', {
        type: 'structure',
        operation: { action: 'message-remove', messageId: 'm47', replacementPivotId: 'pivot-m47' },
      })
      await expectAllRequests(context, 's')
      await context.repository.executeSessionCommand('s', {
        type: 'structure',
        operation: { action: 'message-insert-after', message: text('ins', 'user'), previousId: 'm52' },
      })
      await expectAllRequests(context, 's')
    })

    it('uses the explicit whole-path fallback only for legacy steered records', async () => {
      const context = await setup(factory)
      // Current records: the interrupted assistant segment is finalized as steered before the user.
      await context.repository.createSessionRows({ id: 'current', name: 'C' }, [
        ...conversation(10),
        text('seg', 'assistant', { finishReason: 'steered' }),
        text('steer', 'user', { steered: true }),
        text('cont', 'assistant'),
      ])
      let before = context.windows.length
      await expectAllRequests(context, 'current')
      expect(context.windows.length).toBeGreaterThan(before)
      expect(context.windows.slice(before).every((read) => read.status === 'ready')).toBe(true)
      // Legacy records stored the steered user after the reply it interrupted.
      await context.repository.createSessionRows({ id: 'legacy', name: 'L' }, [
        ...conversation(10),
        text('late', 'assistant', { finishReason: 'stop' }),
        text('steer', 'user', { steered: true }),
      ])
      before = context.windows.length
      await expectAllRequests(context, 'legacy')
      expect(context.windows.length).toBeGreaterThan(before)
      expect(
        context.windows
          .slice(before)
          .every((read) => read.status === 'unavailable' && read.reason === 'legacy-steering')
      ).toBe(true)
    })

    it('freezes the steering scope lazily and reports a changed topology as null', async () => {
      const context = await setup(factory)
      await context.repository.createSessionRows({ id: 's', name: 'S' }, conversation(30))
      const reply = await send(context.repository, 's', 0, 'none')
      const request = {
        sessionId: 's',
        targetMessageId: reply,
        includeConversationIds: true,
        maxContextMessageCount: 4,
      }
      const bounded = await readRowContextSource(context.rows, request)
      const whole = await readRowContextSource(context.rows, { ...request, includePathMessageIds: true })
      expect(bounded?.conversationMessageIds).toBeUndefined()
      expect(bounded?.conversationScope).toBeTypeOf('function')
      // Streaming writes after the read do not change the frozen scope.
      await context.repository.executeSessionCommand('s', {
        type: 'update',
        messageId: reply,
        updater: (current) => ({ ...current!, contentParts: [{ type: 'text', text: 'streamed' }] }),
      })
      expect(await bounded!.conversationScope!()).toEqual(new Set(whole!.conversationMessageIds))
      await context.repository.executeSessionCommand('s', {
        type: 'structure',
        operation: { action: 'message-remove', messageId: 'm5', replacementPivotId: 'pivot-m5' },
      })
      expect(await bounded!.conversationScope!()).toBeNull()
    })

    it('takes resources from a verified library and falls back to the path union without one', async () => {
      const context = await setup(factory)
      await context.repository.createSessionRows({ id: 's', name: 'S' }, conversation(200, { files: true }))
      const request = { sessionId: 's', maxContextMessageCount: 4 }
      const merged = (source: SessionContextSource | null) =>
        sessionFileResources(source?.resources, source?.beforeTarget)
      const withLibrary = await context.repository.getSessionContextSource(request)
      const whole = await context.repository.getSessionContextSource({ ...request, includePathMessageIds: true })
      if (context.rows.readResourceLibrary) {
        expect(withLibrary?.resources?.revision).toBe(withLibrary?.revision)
        expect(withLibrary?.beforeTarget.fileResourceKeys).toEqual([])
        expect(withLibrary?.beforeTarget.sandboxSeedAttachments).toEqual([])
      }
      expect(merged(withLibrary)).toEqual(merged(whole))
      // Without a library capability the bounded read unites the path's resources itself.
      const library = { read: context.rows.readResourceLibrary, commit: context.rows.commitResourceLibrary }
      context.rows.readResourceLibrary = undefined
      context.rows.commitResourceLibrary = undefined
      try {
        const without = await context.repository.getSessionContextSource(request)
        const wholeWithout = await context.repository.getSessionContextSource({
          ...request,
          includePathMessageIds: true,
        })
        expect(without?.resources).toBeUndefined()
        expect(without?.beforeTarget).toEqual(wholeWithout?.beforeTarget)
        expect(merged(without)).toEqual(merged(wholeWithout))
        // The same resources as with the library, which lists them in registration order.
        expect(new Set(merged(without).keys)).toEqual(new Set(merged(whole).keys))
        expect(without?.beforeTarget.fileResourceKeys.length).toBe(4)
      } finally {
        context.rows.readResourceLibrary = library.read
        context.rows.commitResourceLibrary = library.commit
      }
    })

    it('does not read the whole path on a warm send; reads do not grow with the path length', async () => {
      const measure = async (length: number) => {
        const context = await setup(factory)
        await context.repository.createSessionRows({ id: 's', name: 'S' }, conversation(length, { system: true }))
        const request = (target: string) => ({ sessionId: 's', targetMessageId: target, maxContextMessageCount: 10 })
        // Cold first use builds the index once.
        const first = await send(context.repository, 's', 0)
        await context.repository.getSessionContextSource(request(first))
        const builds = contextPathIndexStats.builds
        // A send: the user turn and the generating reply are appended, then the context is read.
        const reply = await send(context.repository, 's', 1, 'none')
        const relations = vi.spyOn(context.rows, 'readMessageRelationsPage')
        const paths = context.rows.readContextPath ? vi.spyOn(context.rows, 'readContextPath') : null
        const metadata = vi.spyOn(context.rows, 'readMessageMetadata')
        const before = context.windows.length
        const reads = context.storageReads?.() ?? 0
        const source = await context.repository.getSessionContextSource(request(reply))
        const storage = (context.storageReads?.() ?? 0) - reads
        const windows = context.windows.slice(before)
        expect(windows).toHaveLength(1)
        expect(windows[0].status).toBe('ready')
        expect(relations).not.toHaveBeenCalled()
        if (paths) expect(paths).not.toHaveBeenCalled()
        expect(metadata).not.toHaveBeenCalled()
        if (context.residentGraph) expect(contextPathIndexStats.builds).toBe(builds)
        // The system head plus the sticky window of a cap of 10.
        expect(source?.candidateMessages[0].id).toBe('sys')
        expect(source?.candidateMessages.length).toBeLessThanOrEqual(12)
        relations.mockRestore()
        paths?.mockRestore()
        metadata.mockRestore()
        return { rowsRead: windows[0].status === 'ready' ? windows[0].window.rowsRead : -1, storage }
      }
      const short = await measure(300)
      const long = await measure(1200)
      expect(short.rowsRead).toBeLessThan(30)
      expect(long.rowsRead).toBe(short.rowsRead)
      expect(long.storage).toBe(short.storage)
    })
  })
}
