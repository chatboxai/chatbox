import { sandboxAttachmentRelPath } from '@shared/sandbox/attachment-path'
import { describe, expect, it, vi } from 'vitest'
import { RowBackedSessionRepository } from '../../application/session/RowBackedSessionRepository'
import { SessionRowWriteQueue } from '../../application/session/SessionRowWriteQueue'
import { InMemorySessionRecordStore } from '../../persistence/memory-session-record-store'
import type { ResourceReference } from '../../resources'
import type { Message } from '../../types'
import type { SessionRowStorePort } from '../session-row-store'

/**
 * Session-shared resource library semantics, run against every row-store adapter.
 * All threads and branches of one session share one library; messages only reference it.
 */
export type SessionResourceLibraryContractFactory = () => SessionRowStorePort | Promise<SessionRowStorePort>

type MessageFile = NonNullable<Message['files']>[number]

export const file = (name: string, storageKey: string, extra: Partial<MessageFile> = {}): MessageFile => ({
  id: `id-${storageKey}`,
  name,
  fileType: 'text/plain',
  storageKey,
  ...extra,
})

export const message = (id: string, role: Message['role'], extra: Partial<Message> = {}): Message => ({
  id,
  role,
  contentParts: [{ type: 'text', text: id }],
  timestamp: 1,
  ...extra,
})

const toolResult = (id: string, resultStorageKey: string): Message =>
  message(id, 'assistant', {
    contentParts: [
      {
        type: 'tool-call',
        state: 'result',
        toolCallId: `${id}-call`,
        toolName: 'web_fetch',
        args: {},
        result: { truncated: true },
        resultStorageKey,
      },
    ],
  })

async function setup(factory: SessionResourceLibraryContractFactory) {
  const rows = await factory()
  await rows.initialize()
  const repository = new RowBackedSessionRepository({
    records: new InMemorySessionRecordStore(),
    rows,
    writes: new SessionRowWriteQueue((_id, operation) => operation()),
  })
  return { rows, repository }
}

async function references(repository: RowBackedSessionRepository, sessionId: string): Promise<ResourceReference[]> {
  const result: ResourceReference[] = []
  for await (const reference of repository.iterateSessionResourceReferences(sessionId)) result.push(reference)
  return result
}

async function contextResources(repository: RowBackedSessionRepository, sessionId: string, targetMessageId?: string) {
  const source = await repository.getSessionContextSource({ sessionId, targetMessageId })
  if (!source) throw new Error('Missing context source')
  return source.resources
}

export function describeSessionResourceLibraryContract(label: string, factory: SessionResourceLibraryContractFactory) {
  describe(`session resource library (${label})`, () => {
    it('shares resources of every branch with the selected branch', async () => {
      const { repository } = await setup(factory)
      await repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('root.txt', 'file:root')] }),
        toolResult('a0', 'tool:old-branch'),
        message('u1', 'user', { files: [file('branch.txt', 'file:branch')] }),
        message('a1', 'assistant'),
      ])
      // Retry a0: the new reply forms a branch that excludes a0, u1 and a1.
      await repository.executeSessionCommand('s', {
        type: 'structure',
        operation: {
          action: 'message-retry',
          messageId: 'a0',
          reply: message('a0b', 'assistant'),
          identity: { seedListId: 'seed', storedListId: 'original', newListId: 'alternative', createdAt: 2 },
        },
      })
      const resources = await contextResources(repository, 's', 'a0b')
      expect(resources?.fileResourceKeys).toEqual(
        expect.arrayContaining(['file:root', 'file:branch', 'tool:old-branch'])
      )
      expect(resources?.sandboxSeedAttachments.map((seed) => seed.storageKey)).toEqual(
        expect.arrayContaining(['file:root', 'file:branch'])
      )
    })

    it('shares resources of archived threads with the current thread', async () => {
      const { repository } = await setup(factory)
      await repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', {
          files: [file('old-thread.txt', 'file:old-thread')],
          links: [{ id: 'l', url: 'https://example.com', title: 'Example', storageKey: 'link:old-thread' }],
        }),
      ])
      await repository.executeSessionCommand('s', {
        type: 'structure',
        operation: {
          action: 'thread-create',
          archiveId: 'archived',
          now: 2,
          systemMessageId: 'sys',
          defaultSystemPrompt: 'Prompt',
        },
      })
      await repository.executeSessionCommand('s', { type: 'append', messages: [message('u-new', 'user')] })
      const resources = await contextResources(repository, 's')
      expect(resources?.fileResourceKeys).toEqual(expect.arrayContaining(['file:old-thread', 'link:old-thread']))
      expect(resources?.sandboxSeedAttachments.map((seed) => seed.name)).toContain('old-thread.txt')
    })

    it('keeps a resource after its originating message is deleted, including for orphan cleanup', async () => {
      const { repository } = await setup(factory)
      await repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user'),
        message('u1', 'user', {
          files: [file('kept.pdf', 'file:kept', { rawStorageKey: 'file:kept_raw', fileType: 'application/pdf' })],
          contentParts: [{ type: 'image', storageKey: 'picture:kept' }],
        }),
        message('a1', 'assistant'),
      ])
      await repository.readSessionResourceLibrary('s')
      await repository.executeSessionCommand('s', {
        type: 'structure',
        operation: { action: 'message-remove', messageId: 'u1', replacementPivotId: 'pivot' },
      })
      const resources = await contextResources(repository, 's')
      expect(resources?.fileResourceKeys).toContain('file:kept')
      expect(resources?.sandboxSeedAttachments).toEqual(
        expect.arrayContaining([expect.objectContaining({ storageKey: 'file:kept', rawStorageKey: 'file:kept_raw' })])
      )
      expect(resources?.imageStorageKeys).toContain('picture:kept')
      const keys = (await references(repository, 's')).map((reference) => reference.storageKey)
      expect(keys).toEqual(expect.arrayContaining(['file:kept', 'file:kept_raw', 'picture:kept']))
    })

    it('captures pre-upgrade references before a destructive edit removes them', async () => {
      const { repository, rows } = await setup(factory)
      await repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('legacy.txt', 'file:legacy')] }),
        message('a0', 'assistant'),
      ])
      // createSessionRows is a bulk write: no verified library exists yet.
      expect((await rows.readResourceLibrary?.('s'))?.verifiedRevision ?? null).not.toBe(await rows.getRevision('s'))
      await repository.executeSessionCommand('s', {
        type: 'update',
        messageId: 'u0',
        updater: (current) => {
          if (!current) throw new Error('Missing message')
          return { ...current, files: [] }
        },
      })
      expect((await repository.readSessionResourceLibrary('s'))?.fileResourceKeys).toContain('file:legacy')
    })

    it('isolates libraries by session even when sessions share a blob key', async () => {
      const { repository } = await setup(factory)
      await repository.createSessionRows({ id: 'a', name: 'A' }, [
        message('ua', 'user', { files: [file('shared.txt', 'file:shared'), file('secret.txt', 'file:a-only')] }),
      ])
      await repository.createSessionRows({ id: 'b', name: 'B' }, [
        message('ub', 'user', { files: [file('shared.txt', 'file:shared')] }),
      ])
      const a = await repository.readSessionResourceLibrary('a')
      const b = await repository.readSessionResourceLibrary('b')
      expect(a?.fileResourceKeys).toEqual(expect.arrayContaining(['file:shared', 'file:a-only']))
      expect(b?.fileResourceKeys).toEqual(['file:shared'])
      expect(b?.entries.every((entry) => entry.storageKey !== 'file:a-only')).toBe(true)
      expect((await references(repository, 'b')).map((reference) => reference.storageKey)).not.toContain('file:a-only')
    })

    it('keeps same-name uploads apart, never overwrites, and normalizes traversal names', async () => {
      const { repository } = await setup(factory)
      await repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('report.pdf', 'file:report-v1')] }),
        message('u1', 'user', {
          files: [file('report.pdf', 'file:report-v2'), file('../../etc/passwd', 'file:traversal')],
        }),
      ])
      await repository.readSessionResourceLibrary('s')
      // The same identity under a different name is a different sandbox file, not an overwrite.
      await repository.executeSessionCommand('s', {
        type: 'append',
        messages: [message('u2', 'user', { files: [file('renamed.pdf', 'file:report-v1')] })],
      })
      const library = await repository.readSessionResourceLibrary('s')
      const destinations = library?.sandboxSeedAttachments.map((seed) =>
        sandboxAttachmentRelPath(seed.name, seed.rawStorageKey || seed.storageKey || seed.id || '')
      )
      expect(new Set(destinations).size).toBe(destinations?.length)
      expect(library?.sandboxSeedAttachments.filter((seed) => seed.name === 'report.pdf')).toHaveLength(2)
      // The original registration keeps its name; the renamed upload is an additional entry.
      expect(
        library?.sandboxSeedAttachments
          .filter((seed) => seed.storageKey === 'file:report-v1')
          .map((seed) => seed.name)
          .sort()
      ).toEqual(['renamed.pdf', 'report.pdf'])
      for (const destination of destinations ?? []) {
        expect(destination.split('/')).not.toContain('..')
        expect(destination.startsWith('attachments/')).toBe(true)
      }
      expect(destinations).toContain(sandboxAttachmentRelPath('passwd', 'file:traversal'))
    })

    it('rebuilds a library for rows written before the library existed, then reads it without a scan', async () => {
      const { repository, rows } = await setup(factory)
      await repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', {
          files: [
            file('local.txt', '', { storageKey: undefined, localPath: '/Users/me/local.txt' }),
            file('notes.md', 'file:/Users/me/notes.md-10-20'),
            file('rag.pdf', 'file:rag', { ragMode: 'session-retrieval' }),
          ],
        }),
        toolResult('a0', 'tool-result:legacy'),
      ])
      const first = await repository.readSessionResourceLibrary('s')
      // Historical keys are used verbatim; the sandbox destination is the one already shown in history.
      expect(first?.fileResourceKeys).toEqual(
        expect.arrayContaining(['local:/Users/me/local.txt', 'file:/Users/me/notes.md-10-20', 'tool-result:legacy'])
      )
      expect(first?.fileResourceKeys).not.toContain('file:rag')
      expect(first?.sandboxSeedAttachments.map((seed) => seed.name)).toEqual(
        expect.arrayContaining(['local.txt', 'notes.md', 'rag.pdf'])
      )
      expect((await rows.readResourceLibrary?.('s'))?.verifiedRevision).toBe(await rows.getRevision('s'))
      const scan = vi.spyOn(rows, 'iterateRows')
      await repository.executeSessionCommand('s', {
        type: 'append',
        messages: [message('u1', 'user', { files: [file('later.txt', 'file:later')] })],
      })
      const second = await repository.readSessionResourceLibrary('s')
      expect(second?.fileResourceKeys).toContain('file:later')
      expect(scan).not.toHaveBeenCalled()
      expect((await rows.readResourceLibrary?.('s'))?.verifiedRevision).toBe(await rows.getRevision('s'))
    })

    it('rebuilds an unverified library while opening the session, so reopening and the first send skip the scan', async () => {
      const { repository, rows } = await setup(factory)
      await repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('old.txt', 'file:old')] }),
        message('a0', 'assistant'),
      ])
      const scan = vi.spyOn(rows, 'iterateRows')
      const preparing = vi.fn()
      await repository.prepareSessionForOpen({ sessionId: 's', onPreparing: preparing })
      expect(preparing).toHaveBeenCalledOnce()
      expect(scan).toHaveBeenCalledOnce()
      expect((await rows.readResourceLibrary?.('s'))?.verifiedRevision).toBe(await rows.getRevision('s'))

      // Reopening, also from a fresh repository instance, neither scans nor reports preparation work.
      const reopened = new RowBackedSessionRepository({
        records: new InMemorySessionRecordStore(),
        rows,
        writes: new SessionRowWriteQueue((_id, operation) => operation()),
      })
      const again = vi.fn()
      await reopened.prepareSessionForOpen({ sessionId: 's', onPreparing: again })
      await repository.prepareSessionForOpen({ sessionId: 's', onPreparing: again })
      expect(again).not.toHaveBeenCalled()

      // The first send after opening writes and reads context on the verified fast path.
      await repository.executeSessionCommand('s', {
        type: 'append',
        messages: [message('u1', 'user', { files: [file('new.txt', 'file:new')] })],
      })
      expect((await contextResources(repository, 's'))?.fileResourceKeys).toEqual(
        expect.arrayContaining(['file:old', 'file:new'])
      )
      expect(scan).toHaveBeenCalledOnce()
    })

    it('keeps the send-time rebuild when the library goes stale after the session was opened', async () => {
      const { repository, rows } = await setup(factory)
      await repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('before.txt', 'file:before')] }),
      ])
      await repository.prepareSessionForOpen({ sessionId: 's' })
      const snapshot = await rows.readSnapshot('s')
      if (!snapshot) throw new Error('Missing snapshot')
      const imported = structuredClone(snapshot)
      imported.revision += 1
      imported.rows.messages[0].message = message('u0', 'user', { files: [file('imported.txt', 'file:imported')] })
      await rows.writeRows(imported, snapshot.revision)
      const scan = vi.spyOn(rows, 'iterateRows')
      const resources = await contextResources(repository, 's')
      expect(resources?.fileResourceKeys).toEqual(expect.arrayContaining(['file:before', 'file:imported']))
      expect(scan).toHaveBeenCalledOnce()
      expect((await rows.readResourceLibrary?.('s'))?.verifiedRevision).toBe(imported.revision)
    })

    it('verifies an empty library for a session without resources and does not rescan it', async () => {
      const { repository, rows } = await setup(factory)
      await repository.createSessionRows({ id: 's', name: 'S' }, [message('u0', 'user'), message('a0', 'assistant')])
      const first = await repository.readSessionResourceLibrary('s')
      expect(first).toMatchObject({ entries: [], sandboxSeedAttachments: [], fileResourceKeys: [] })
      expect((await rows.readResourceLibrary?.('s'))?.verifiedRevision).toBe(await rows.getRevision('s'))
      const scan = vi.spyOn(rows, 'iterateRows')
      await repository.executeSessionCommand('s', { type: 'append', messages: [message('u1', 'user')] })
      expect((await contextResources(repository, 's'))?.entries).toEqual([])
      expect(scan).not.toHaveBeenCalled()
    })

    it('removes the library with its session', async () => {
      const { repository, rows } = await setup(factory)
      await repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('gone.txt', 'file:gone')] }),
      ])
      await repository.readSessionResourceLibrary('s')
      expect((await rows.readResourceLibrary?.('s'))?.entries.length).toBeGreaterThan(0)
      await repository.deleteSession('s')
      const stored = await rows.readResourceLibrary?.('s')
      expect(stored?.entries ?? []).toEqual([])
      expect(stored?.verifiedRevision ?? null).toBeNull()
      expect(await repository.readSessionResourceLibrary('s')).toBeNull()
    })

    it('rebuilds a copied session from the copied references only', async () => {
      const { repository } = await setup(factory)
      await repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('copied.txt', 'file:copied')] }),
        message('u1', 'user', { files: [file('deleted.txt', 'file:deleted-before-copy')] }),
        message('a1', 'assistant'),
      ])
      await repository.readSessionResourceLibrary('s')
      const removed = await repository.executeSessionCommand('s', {
        type: 'structure',
        operation: { action: 'message-remove', messageId: 'u1', replacementPivotId: 'pivot' },
      })
      await repository.copySessionRows({
        sessionId: 's',
        expectedRevision: removed.delta.revision,
        targetSessionId: 'copy',
        createdAt: 3,
        scope: { type: 'session' },
      })
      const copy = await repository.readSessionResourceLibrary('copy')
      expect(copy?.fileResourceKeys).toContain('file:copied')
      expect(copy?.fileResourceKeys).not.toContain('file:deleted-before-copy')
      // The source keeps its own library.
      expect((await repository.readSessionResourceLibrary('s'))?.fileResourceKeys).toContain('file:deleted-before-copy')
    })

    it('invalidates and rebuilds the library when a bulk import replaces the rows', async () => {
      const { repository, rows } = await setup(factory)
      await repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('before.txt', 'file:before')] }),
      ])
      await repository.readSessionResourceLibrary('s')
      const snapshot = await rows.readSnapshot('s')
      if (!snapshot) throw new Error('Missing snapshot')
      const imported = structuredClone(snapshot)
      imported.revision += 1
      imported.rows.messages[0].message = message('u0', 'user', { files: [file('imported.txt', 'file:imported')] })
      await rows.writeRows(imported, snapshot.revision)
      const library = await repository.readSessionResourceLibrary('s')
      // A replacement never unregisters: the library is the union.
      expect(library?.fileResourceKeys).toEqual(expect.arrayContaining(['file:before', 'file:imported']))
      expect(library?.revision).toBe(imported.revision)
    })
  })
}
