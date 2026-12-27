import { describe, expect, it, vi } from 'vitest'
import { RowBackedSessionRepository } from '../../application/session/RowBackedSessionRepository'
import { SessionRowWriteQueue } from '../../application/session/SessionRowWriteQueue'
import { backupResourceReferences, toBackupMessage } from '../../backup-v3/records'
import { InMemorySessionRecordStore } from '../../persistence/memory-session-record-store'
import type { SessionRowSnapshot, SessionRowStorePort } from '../session-row-store'
import { file, message } from './session-resource-library-contract'

/**
 * Upgrade / downgrade / re-upgrade compatibility of the session resource library.
 *
 * A harness launches one app build at a time over the same persisted storage:
 * - `new`: this branch.
 * - `old`: a build without the library. Its row store has no library methods and none
 *   of its writes touch the library tables/stores, which is exactly what the base code
 *   does (the library diff only adds statements/stores; it changes no existing ones).
 * Old-build orphan cleanup is modeled by the base `iterateSessionResourceReferences`,
 * which only scans message rows when the store has no library.
 */
export interface SessionResourceLibraryCompatHarness {
  /** Closes the previous launch and opens the same storage as the given build. */
  launch(build: 'old' | 'new'): Promise<SessionRowStorePort>
  /** Makes the verified-marker write fail inside its transaction (crash injection), when supported. */
  failLibraryWrites?(enabled: boolean): Promise<void>
}

export type SessionResourceLibraryCompatFactory = () =>
  | SessionResourceLibraryCompatHarness
  | Promise<SessionResourceLibraryCompatHarness>

/** An old build's row store: no library capability (the base store has none). */
export function withoutResourceLibrary<T extends SessionRowStorePort>(store: T): SessionRowStorePort {
  return new Proxy(store, {
    get(target, property) {
      if (property === 'readResourceLibrary' || property === 'commitResourceLibrary') return undefined
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

function repositoryFor(rows: SessionRowStorePort) {
  return new RowBackedSessionRepository({
    records: new InMemorySessionRecordStore(),
    rows,
    writes: new SessionRowWriteQueue((_id, operation) => operation()),
  })
}

async function launch(harness: SessionResourceLibraryCompatHarness, build: 'old' | 'new') {
  const rows = await harness.launch(build)
  await rows.initialize()
  if (build === 'old') {
    expect(rows.readResourceLibrary).toBeUndefined()
    expect(rows.commitResourceLibrary).toBeUndefined()
  }
  return { rows, repository: repositoryFor(rows) }
}

type Repository = ReturnType<typeof repositoryFor>

async function referencedKeys(repository: Repository, sessionId: string): Promise<string[]> {
  const keys: string[] = []
  for await (const reference of repository.iterateSessionResourceReferences(sessionId)) keys.push(reference.storageKey)
  return keys
}

/** The core of `storage_clear`: delete every blob no listed session references. */
async function collectGarbage(repository: Repository, blobs: Set<string>): Promise<string[]> {
  const referenced = new Set<string>()
  for (const sessionId of await repository.getAllSessionIds())
    for (const key of await referencedKeys(repository, sessionId)) referenced.add(key)
  const deleted = [...blobs].filter((key) => !referenced.has(key))
  for (const key of deleted) blobs.delete(key)
  return deleted
}

/** Keys visible to generation: the session library united with the current path (new), or path only (old). */
async function visibleKeys(repository: Repository, sessionId: string): Promise<string[]> {
  const source = await repository.getSessionContextSource({ sessionId })
  if (!source) throw new Error('Missing context source')
  return [...new Set([...(source.resources?.fileResourceKeys ?? []), ...(source.beforeTarget.fileResourceKeys ?? [])])]
}

function removeMessage(repository: Repository, sessionId: string, messageId: string) {
  return repository.executeSessionCommand(sessionId, {
    type: 'structure',
    operation: { action: 'message-remove', messageId, replacementPivotId: `pivot-${messageId}` },
  })
}

function dropFiles(repository: Repository, sessionId: string, messageId: string) {
  return repository.executeSessionCommand(sessionId, {
    type: 'update',
    messageId,
    updater: (current) => {
      if (!current) throw new Error('Missing message')
      return { ...current, files: [] }
    },
  })
}

/** Restores a session snapshot as the backup importer does (or a bulk write where the store has no importer). */
async function restore(rows: SessionRowStorePort, snapshot: SessionRowSnapshot) {
  if (rows.stageImportRows) {
    const writer = await rows.stageImportRows(snapshot.record, `restore-${snapshot.rows.sessionId}`)
    await writer.appendRows([
      ...snapshot.rows.threads.map((thread) => ({ kind: 'thread' as const, thread })),
      ...snapshot.rows.messages.map((row) => ({ kind: 'message' as const, message: row })),
    ])
    await writer.prepare()
    await writer.publish()
    await writer.dispose()
    return
  }
  const current = await rows.getRevision(snapshot.rows.sessionId)
  await rows.writeRows({ ...snapshot, revision: (current ?? 0) + 1 }, current)
}

export function describeSessionResourceLibraryCompatContract(
  label: string,
  factory: SessionResourceLibraryCompatFactory
) {
  describe(`session resource library compatibility (${label})`, () => {
    it('lets an old build read and write a database that has the library schema', async () => {
      const harness = await factory()
      const created = await launch(harness, 'new')
      await created.repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('a.txt', 'file:a')] }),
      ])
      await created.repository.readSessionResourceLibrary('s')

      const old = await launch(harness, 'old')
      expect(await visibleKeys(old.repository, 's')).toEqual(['file:a'])
      await old.repository.executeSessionCommand('s', {
        type: 'append',
        messages: [message('u1', 'user', { files: [file('b.txt', 'file:b')] })],
      })
      expect((await old.rows.readSnapshot('s'))?.rows.messages.map((row) => row.messageId)).toEqual(['u0', 'u1'])

      const upgraded = await launch(harness, 'new')
      expect((await upgraded.rows.readSnapshot('s'))?.rows.messages.map((row) => row.messageId)).toEqual(['u0', 'u1'])
    })

    it('never serves a library made stale by an old-build write; one scan rebuilds it', async () => {
      const harness = await factory()
      const first = await launch(harness, 'new')
      await first.repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('a.txt', 'file:a')] }),
      ])
      await first.repository.readSessionResourceLibrary('s')
      const verifiedAt = await first.rows.getRevision('s')
      expect((await first.rows.readResourceLibrary?.('s'))?.verifiedRevision).toBe(verifiedAt)

      const old = await launch(harness, 'old')
      await old.repository.executeSessionCommand('s', {
        type: 'append',
        messages: [message('u1', 'user', { files: [file('b.txt', 'file:b')] })],
      })

      const upgraded = await launch(harness, 'new')
      const revision = await upgraded.rows.getRevision('s')
      // The old build advanced the revision without touching the marker: the marker is now stale.
      expect(revision).toBeGreaterThan(verifiedAt ?? 0)
      expect((await upgraded.rows.readResourceLibrary?.('s'))?.verifiedRevision).toBe(verifiedAt)
      const scan = vi.spyOn(upgraded.rows, 'iterateRows')
      const library = await upgraded.repository.readSessionResourceLibrary('s')
      expect(library?.fileResourceKeys).toEqual(expect.arrayContaining(['file:a', 'file:b']))
      expect(library?.revision).toBe(revision)
      expect(scan).toHaveBeenCalledTimes(1)
      expect((await upgraded.rows.readResourceLibrary?.('s'))?.verifiedRevision).toBe(revision)
      await upgraded.repository.readSessionResourceLibrary('s')
      expect(scan).toHaveBeenCalledTimes(1)
    })

    it('captures old-build references before the first destructive write after re-upgrade', async () => {
      const harness = await factory()
      const first = await launch(harness, 'new')
      await first.repository.createSessionRows({ id: 's', name: 'S' }, [message('u0', 'user')])
      await first.repository.readSessionResourceLibrary('s')

      const old = await launch(harness, 'old')
      await old.repository.executeSessionCommand('s', {
        type: 'append',
        messages: [message('u1', 'user', { files: [file('old-build.txt', 'file:old-build')] })],
      })

      // No library read happens before the edit that drops the old-build reference.
      const upgraded = await launch(harness, 'new')
      await dropFiles(upgraded.repository, 's', 'u1')
      expect((await upgraded.repository.readSessionResourceLibrary('s'))?.fileResourceKeys).toContain('file:old-build')
      expect(await referencedKeys(upgraded.repository, 's')).toContain('file:old-build')
    })

    it('does not trust a cached verification after another build writes (concurrent old tab)', async () => {
      const harness = await factory()
      const current = await launch(harness, 'new')
      await current.repository.createSessionRows({ id: 's', name: 'S' }, [message('u0', 'user')])
      await current.repository.readSessionResourceLibrary('s')
      // An old build shares the storage while the new repository instance keeps its in-memory state.
      const oldRows = await harness.launch('old')
      await oldRows.initialize()
      await repositoryFor(oldRows).executeSessionCommand('s', {
        type: 'append',
        messages: [message('u1', 'user', { files: [file('tab.txt', 'file:old-tab')] })],
      })
      const reopened = await launch(harness, 'new')
      // A fresh store under the long-lived repository: only the repository cache is stale.
      const repository = new RowBackedSessionRepository({
        records: new InMemorySessionRecordStore(),
        rows: reopened.rows,
        writes: new SessionRowWriteQueue((_id, operation) => operation()),
      })
      Object.assign(repository, {
        verifiedResourceLibraries: (current.repository as unknown as { verifiedResourceLibraries: unknown })
          .verifiedResourceLibraries,
      })
      await dropFiles(repository, 's', 'u1')
      expect((await repository.readSessionResourceLibrary('s'))?.fileResourceKeys).toContain('file:old-tab')
    })

    it('rolls back session-wide visibility after downgrade; rows-referenced bytes stay safe from old cleanup', async () => {
      const harness = await factory()
      const blobs = new Set(['file:root', 'file:branch'])
      const first = await launch(harness, 'new')
      await first.repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('root.txt', 'file:root')] }),
        message('a0', 'assistant'),
        message('u1', 'user', { files: [file('branch.txt', 'file:branch')] }),
        message('a1', 'assistant'),
      ])
      // Retry a0: the selected branch no longer contains u1.
      await first.repository.executeSessionCommand('s', {
        type: 'structure',
        operation: {
          action: 'message-retry',
          messageId: 'a0',
          reply: message('a0b', 'assistant'),
          identity: { seedListId: 'seed', storedListId: 'original', newListId: 'alternative', createdAt: 2 },
        },
      })
      expect(await visibleKeys(first.repository, 's')).toEqual(expect.arrayContaining(['file:root', 'file:branch']))

      const old = await launch(harness, 'old')
      // Old visibility is the current path only.
      expect(await visibleKeys(old.repository, 's')).toEqual(['file:root'])
      // The other branch still references its blob, so the old cleanup keeps the bytes.
      expect(await collectGarbage(old.repository, blobs)).toEqual([])

      const upgraded = await launch(harness, 'new')
      expect(await visibleKeys(upgraded.repository, 's')).toEqual(expect.arrayContaining(['file:root', 'file:branch']))
    })

    it('keeps library-only bytes under the new cleanup; the old cleanup deletes them after downgrade', async () => {
      const harness = await factory()
      const blobs = new Set(['file:kept', 'file:kept_raw', 'picture:kept'])
      const first = await launch(harness, 'new')
      await first.repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user'),
        message('u1', 'user', {
          files: [file('kept.pdf', 'file:kept', { rawStorageKey: 'file:kept_raw' })],
          contentParts: [{ type: 'image', storageKey: 'picture:kept' }],
        }),
        message('a1', 'assistant'),
      ])
      await first.repository.readSessionResourceLibrary('s')
      await removeMessage(first.repository, 's', 'u1')
      expect(await visibleKeys(first.repository, 's')).toContain('file:kept')
      expect(await collectGarbage(first.repository, blobs)).toEqual([])

      const old = await launch(harness, 'old')
      // Bytes are still present until the old cleanup runs, but nothing in the old build can see them.
      expect([...blobs].sort()).toEqual(['file:kept', 'file:kept_raw', 'picture:kept'])
      expect(await visibleKeys(old.repository, 's')).not.toContain('file:kept')
      expect(await referencedKeys(old.repository, 's')).toEqual([])
      // Inevitable: the old cleanup does not know the library and deletes the library-only bytes.
      expect((await collectGarbage(old.repository, blobs)).sort()).toEqual([
        'file:kept',
        'file:kept_raw',
        'picture:kept',
      ])

      // Re-upgrade: the entry survived (keys only) but its bytes are gone; the entry is dangling.
      const upgraded = await launch(harness, 'new')
      const library = await upgraded.repository.readSessionResourceLibrary('s')
      expect(library?.fileResourceKeys).toContain('file:kept')
      expect(blobs.has('file:kept')).toBe(false)
    })

    it('restores library-only visibility on re-upgrade when the old cleanup did not run', async () => {
      const harness = await factory()
      const blobs = new Set(['file:kept'])
      const first = await launch(harness, 'new')
      await first.repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user'),
        message('u1', 'user', { files: [file('kept.txt', 'file:kept')] }),
        message('a1', 'assistant'),
      ])
      await first.repository.readSessionResourceLibrary('s')
      await removeMessage(first.repository, 's', 'u1')

      const old = await launch(harness, 'old')
      expect(await visibleKeys(old.repository, 's')).not.toContain('file:kept')
      await old.repository.executeSessionCommand('s', { type: 'append', messages: [message('u2', 'user')] })

      const upgraded = await launch(harness, 'new')
      expect(await visibleKeys(upgraded.repository, 's')).toContain('file:kept')
      expect(await collectGarbage(upgraded.repository, blobs)).toEqual([])
      expect(blobs.has('file:kept')).toBe(true)
    })

    it('treats a message deleted before the upgrade as a normal orphan for both builds', async () => {
      const harness = await factory()
      const blobs = new Set(['file:x', 'file:y'])
      const old = await launch(harness, 'old')
      await old.repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('y.txt', 'file:y')] }),
        message('u1', 'user', { files: [file('x.txt', 'file:x')] }),
        message('a1', 'assistant'),
      ])
      await removeMessage(old.repository, 's', 'u1')

      const upgraded = await launch(harness, 'new')
      const library = await upgraded.repository.readSessionResourceLibrary('s')
      expect(library?.fileResourceKeys).toEqual(['file:y'])
      expect(await collectGarbage(upgraded.repository, blobs)).toEqual(['file:x'])
    })

    it('deleting after downgrade: unregistered references are orphans, registered ones stay in the library', async () => {
      const harness = await factory()
      const blobs = new Set(['file:registered', 'file:never-registered'])
      const first = await launch(harness, 'new')
      await first.repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('r.txt', 'file:registered')] }),
        message('a0', 'assistant'),
      ])
      await first.repository.createSessionRows({ id: 't', name: 'T' }, [
        message('v0', 'user', { files: [file('n.txt', 'file:never-registered')] }),
        message('b0', 'assistant'),
      ])
      // Only s is registered (a library read, as generation does). t is never touched by the new build.
      await first.repository.readSessionResourceLibrary('s')

      const old = await launch(harness, 'old')
      await removeMessage(old.repository, 's', 'u0')
      await removeMessage(old.repository, 't', 'v0')
      // Bytes stay until cleanup; old cleanup would delete both.
      expect(await referencedKeys(old.repository, 's')).toEqual([])
      expect(await referencedKeys(old.repository, 't')).toEqual([])

      const upgraded = await launch(harness, 'new')
      expect((await upgraded.repository.readSessionResourceLibrary('s'))?.fileResourceKeys).toEqual(['file:registered'])
      expect((await upgraded.repository.readSessionResourceLibrary('t'))?.fileResourceKeys).toEqual([])
      expect(await collectGarbage(upgraded.repository, blobs)).toEqual(['file:never-registered'])
    })

    it('an old-build session delete leaves an inert library; a same-id restore unites it, other sessions stay isolated', async () => {
      const harness = await factory()
      const blobs = new Set(['file:only-in-library', 'file:restored', 'file:other'])
      const first = await launch(harness, 'new')
      await first.repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('lib.txt', 'file:only-in-library')] }),
        message('u1', 'user', { files: [file('restored.txt', 'file:restored')] }),
        message('a1', 'assistant'),
      ])
      await first.repository.createSessionRows({ id: 'other', name: 'O' }, [
        message('o0', 'user', { files: [file('other.txt', 'file:other')] }),
      ])
      await first.repository.readSessionResourceLibrary('s')
      await first.repository.readSessionResourceLibrary('other')
      await removeMessage(first.repository, 's', 'u0')
      const backup = await first.rows.readSnapshot('s')
      if (!backup) throw new Error('Missing snapshot')

      const old = await launch(harness, 'old')
      await old.repository.deleteSession('s')

      const between = await launch(harness, 'new')
      // The old build could not remove the library rows: they stay, unreachable and protecting nothing.
      expect((await between.rows.readResourceLibrary?.('s'))?.entries.map((entry) => entry.storageKey)).toEqual(
        expect.arrayContaining(['file:only-in-library', 'file:restored'])
      )
      expect(await between.repository.readSessionResourceLibrary('s')).toBeNull()
      expect(await between.repository.getAllSessionIds()).not.toContain('s')
      expect(await collectGarbage(between.repository, new Set(blobs))).toEqual(
        expect.arrayContaining(['file:only-in-library', 'file:restored'])
      )

      const oldAgain = await launch(harness, 'old')
      await restore(oldAgain.rows, backup)

      const upgraded = await launch(harness, 'new')
      const restored = await upgraded.repository.readSessionResourceLibrary('s')
      // Union on restore: the same session id gets back the entries its library held before the old delete.
      expect(restored?.fileResourceKeys).toEqual(expect.arrayContaining(['file:restored', 'file:only-in-library']))
      expect((await upgraded.repository.readSessionResourceLibrary('other'))?.fileResourceKeys).toEqual(['file:other'])
    })

    it('a new-build session delete removes the library, so a same-id restore starts from its rows', async () => {
      const harness = await factory()
      const first = await launch(harness, 'new')
      await first.repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('lib.txt', 'file:only-in-library')] }),
        message('u1', 'user', { files: [file('restored.txt', 'file:restored')] }),
        message('a1', 'assistant'),
      ])
      await first.repository.readSessionResourceLibrary('s')
      await removeMessage(first.repository, 's', 'u0')
      const backup = await first.rows.readSnapshot('s')
      if (!backup) throw new Error('Missing snapshot')
      await first.repository.deleteSession('s')
      await restore(first.rows, backup)
      expect((await first.repository.readSessionResourceLibrary('s'))?.fileResourceKeys).toEqual(['file:restored'])
    })

    it('backups carry message references only: library-only resources are not exported and not rebuilt', async () => {
      const harness = await factory()
      const first = await launch(harness, 'new')
      await first.repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('kept.txt', 'file:library-only')] }),
        message('u1', 'user', { files: [file('live.txt', 'file:live')] }),
        message('a1', 'assistant'),
      ])
      await first.repository.readSessionResourceLibrary('s')
      await removeMessage(first.repository, 's', 'u0')
      // The export source emits session, thread and message records; resources follow their references.
      const exported: string[] = []
      for await (const row of first.rows.iterateRows({ sessionId: 's', consistency: 'export' }))
        if (row.kind === 'message')
          for (const reference of backupResourceReferences({ type: 'message', message: toBackupMessage(row.message) }))
            exported.push(reference.storageKey)
      expect(exported).toEqual(['file:live'])
      expect(exported).not.toContain('file:library-only')
      const backup = await first.rows.readSnapshot('s')
      if (!backup) throw new Error('Missing snapshot')

      // Restoring the backup on a fresh device (new or old build) rebuilds only from the rows.
      const fresh = await factory()
      const device = await launch(fresh, 'new')
      await restore(device.rows, backup)
      expect((await device.repository.readSessionResourceLibrary('s'))?.fileResourceKeys).toEqual(['file:live'])
    })

    it('a failed library rebuild stamps no marker, publishes no partial entries and keeps the rows', async () => {
      const harness = await factory()
      if (!harness.failLibraryWrites) return
      const old = await launch(harness, 'old')
      await old.repository.createSessionRows({ id: 's', name: 'S' }, [
        message('u0', 'user', { files: [file('a.txt', 'file:a'), file('b.txt', 'file:b')] }),
        message('u1', 'user', { files: [file('c.txt', 'file:c')] }),
      ])
      const upgraded = await launch(harness, 'new')
      const before = await upgraded.rows.readSnapshot('s')
      await harness.failLibraryWrites(true)
      await expect(upgraded.repository.readSessionResourceLibrary('s')).rejects.toThrow()
      // Generation falls back to path facts when the library cannot be built.
      const source = await upgraded.repository.getSessionContextSource({ sessionId: 's' })
      expect(source?.resources).toBeUndefined()
      expect(source?.beforeTarget.fileResourceKeys).toEqual(expect.arrayContaining(['file:a', 'file:b', 'file:c']))
      const stored = await upgraded.rows.readResourceLibrary?.('s')
      expect(stored?.entries ?? []).toEqual([])
      expect(stored?.verifiedRevision ?? null).toBeNull()
      expect(await upgraded.rows.readSnapshot('s')).toEqual(before)
      await harness.failLibraryWrites(false)

      const restarted = await launch(harness, 'new')
      expect((await restarted.repository.readSessionResourceLibrary('s'))?.fileResourceKeys).toEqual(
        expect.arrayContaining(['file:a', 'file:b', 'file:c'])
      )
      expect((await restarted.rows.readResourceLibrary?.('s'))?.verifiedRevision).toBe(
        await restarted.rows.getRevision('s')
      )
    })

    it('a failed registration aborts the whole row write: no rows, no entries, no marker advance', async () => {
      const harness = await factory()
      if (!harness.failLibraryWrites) return
      const first = await launch(harness, 'new')
      await first.repository.createSessionRows({ id: 's', name: 'S' }, [message('u0', 'user')])
      await first.repository.readSessionResourceLibrary('s')
      const before = await first.rows.readSnapshot('s')
      const marker = (await first.rows.readResourceLibrary?.('s'))?.verifiedRevision
      await harness.failLibraryWrites(true)
      await expect(
        first.repository.executeSessionCommand('s', {
          type: 'append',
          messages: [message('u1', 'user', { files: [file('n.txt', 'file:new')] })],
        })
      ).rejects.toThrow()
      await harness.failLibraryWrites(false)
      const restarted = await launch(harness, 'new')
      expect(await restarted.rows.readSnapshot('s')).toEqual(before)
      expect((await restarted.rows.readResourceLibrary?.('s'))?.verifiedRevision).toBe(marker)
      expect((await restarted.repository.readSessionResourceLibrary('s'))?.fileResourceKeys).toEqual([])
    })
  })
}
