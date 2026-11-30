import { afterEach, describe, expect, it } from 'vitest'
import { InMemorySessionRecordStore } from '../../persistence/memory-session-record-store'
import { type NodeSessionRowSqlDatabase, openNodeSessionRowDatabase } from '../../persistence/node-sqlite.test-support'
import {
  OldBuildSqlDatabase,
  setLibraryWriteFailure,
} from '../../persistence/session-resource-library-sql.test-support'
import { SqlSessionRowStore } from '../../persistence/session-row-sql'
import type { SessionRowSnapshot, SessionRowStorePort, SessionRowsDiff } from '../../ports/session-row-store'
import {
  describeSessionResourceLibraryCompatContract,
  type SessionResourceLibraryCompatHarness,
  withoutResourceLibrary,
} from '../../ports/testing/session-resource-library-compat-contract'
import { file, message } from '../../ports/testing/session-resource-library-contract'
import { InMemorySessionRowStore } from '../../persistence/memory-session-row-store'
import { RowBackedSessionRepository } from './RowBackedSessionRepository'
import { SessionRowWriteQueue } from './SessionRowWriteQueue'

const databases: NodeSessionRowSqlDatabase[] = []
afterEach(() => {
  while (databases.length) databases.pop()?.close()
})

function sqlHarness(readByteBudget: 'bounded' | 'none'): SessionResourceLibraryCompatHarness {
  const database = openNodeSessionRowDatabase()
  databases.push(database)
  return {
    launch(build) {
      if (build === 'new') return Promise.resolve(new SqlSessionRowStore(database, undefined, { readByteBudget }))
      return Promise.resolve(
        withoutResourceLibrary(new SqlSessionRowStore(new OldBuildSqlDatabase(database), undefined, { readByteBudget }))
      )
    },
    failLibraryWrites: (enabled) => setLibraryWriteFailure(database, enabled),
  }
}

type MemoryLibraries = Map<string, { verifiedRevision: number | null; entries: Map<string, unknown> }>

/**
 * The in-memory store is not persisted across app versions; it is modeled by one shared
 * instance whose old view hides the library and undoes any library change a row write made.
 */
function memoryHarness(): SessionResourceLibraryCompatHarness {
  const store = new InMemorySessionRowStore()
  const libraries = (store as unknown as { resourceLibraries: MemoryLibraries }).resourceLibraries
  // Row writes of an old build leave the library exactly as it was.
  const sessionOf: Record<string, (first: unknown) => string> = {
    applyDiff: (diff) => (diff as SessionRowsDiff).sessionId,
    writeRows: (snapshot) => (snapshot as SessionRowSnapshot).rows.sessionId,
    deleteRows: (sessionId) => sessionId as string,
  }
  const old = new Proxy(store, {
    get(target, property) {
      if (property === 'readResourceLibrary' || property === 'commitResourceLibrary') return undefined
      const value: unknown = Reflect.get(target, property, target)
      if (typeof value !== 'function') return value
      const sessionIdOf = typeof property === 'string' ? sessionOf[property] : undefined
      if (!sessionIdOf) return value.bind(target)
      return async (...args: unknown[]) => {
        const sessionId = sessionIdOf(args[0])
        const saved = libraries.get(sessionId)
        const copy = saved && { verifiedRevision: saved.verifiedRevision, entries: new Map(saved.entries) }
        try {
          return await value.apply(target, args)
        } finally {
          if (copy) libraries.set(sessionId, copy)
          else libraries.delete(sessionId)
        }
      }
    },
  }) as SessionRowStorePort
  return { launch: async (build) => (build === 'old' ? old : store) }
}

describeSessionResourceLibraryCompatContract('memory', memoryHarness)
describeSessionResourceLibraryCompatContract('SQLite native transport (RN)', () => sqlHarness('none'))
describeSessionResourceLibraryCompatContract('SQLite bounded bridge transport', () => sqlHarness('bounded'))

describe('session resource library SQLite crash and schema compatibility', () => {
  const repositoryFor = (rows: SessionRowStorePort) =>
    new RowBackedSessionRepository({
      records: new InMemorySessionRecordStore(),
      rows,
      writes: new SessionRowWriteQueue((_id, operation) => operation()),
    })

  it('an old build initializes over the library tables without touching them', async () => {
    const database = openNodeSessionRowDatabase()
    databases.push(database)
    const store = new SqlSessionRowStore(database)
    await repositoryFor(store).createSessionRows({ id: 's', name: 'S' }, [
      message('u0', 'user', { files: [file('a.txt', 'file:a')] }),
    ])
    await repositoryFor(store).readSessionResourceLibrary('s')
    const before = await database.query('SELECT * FROM session_resources ORDER BY resource_id')
    // The old schema is CREATE TABLE IF NOT EXISTS only and never enumerates or drops tables.
    const oldStore = withoutResourceLibrary(new SqlSessionRowStore(new OldBuildSqlDatabase(database)))
    await oldStore.initialize()
    expect(await oldStore.readSnapshot('s')).not.toBeNull()
    expect(await database.query('SELECT * FROM session_resources ORDER BY resource_id')).toEqual(before)
  })

  it('stale staging rows left by a crash between staging and publishing are invisible and harmless', async () => {
    const database = openNodeSessionRowDatabase()
    databases.push(database)
    const store = withoutResourceLibrary(new SqlSessionRowStore(new OldBuildSqlDatabase(database)))
    await repositoryFor(store).createSessionRows({ id: 's', name: 'S' }, [
      message('u0', 'user', { files: [file('a.txt', 'file:a')] }),
    ])
    // Crash model: the process dies after the staging batches; neither the publish nor its cleanup runs.
    const crashed = new SqlSessionRowStore(
      {
        execute: (sql) => database.execute(sql),
        query: (sql, params) => database.query(sql, params),
        executeBatch: (statements, options) => {
          const list = [...statements]
          if (list.some((statement) => statement.sql.includes('session_resource_library_state')))
            return Promise.reject(new Error('process died'))
          if (list.some((statement) => statement.sql.startsWith('DELETE FROM session_resources_staging')))
            return Promise.reject(new Error('process died'))
          return database.executeBatch(list, options)
        },
      },
      () => 'crashed-mutation'
    )
    await expect(repositoryFor(crashed).readSessionResourceLibrary('s')).rejects.toThrow('process died')
    expect(
      (await database.query<{ n: number }>('SELECT count(*) AS n FROM session_resources_staging'))[0].n
    ).toBeGreaterThan(0)
    expect(await database.query('SELECT * FROM session_resources')).toEqual([])
    expect(await database.query('SELECT * FROM session_resource_library_state')).toEqual([])

    const restarted = new SqlSessionRowStore(database)
    expect((await repositoryFor(restarted).readSessionResourceLibrary('s'))?.fileResourceKeys).toEqual(['file:a'])
    expect((await restarted.readResourceLibrary('s'))?.verifiedRevision).toBe(await restarted.getRevision('s'))
  })
})
