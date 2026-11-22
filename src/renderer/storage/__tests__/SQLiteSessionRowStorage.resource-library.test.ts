import type { SessionRowSqlBindValue, SessionRowSqlDatabase } from '@chatbox/core'
import { afterEach, vi } from 'vitest'
import {
  type NodeSessionRowSqlDatabase,
  openNodeSessionRowDatabase,
} from '../../../../packages/chatbox-core/src/persistence/node-sqlite.test-support'
import {
  OldBuildSqlDatabase,
  setLibraryWriteFailure,
} from '../../../../packages/chatbox-core/src/persistence/session-resource-library-sql.test-support'
import {
  describeSessionResourceLibraryCompatContract,
  type SessionResourceLibraryCompatHarness,
  withoutResourceLibrary,
} from '../../../../packages/chatbox-core/src/ports/testing/session-resource-library-compat-contract'
import { describeSessionResourceLibraryContract } from '../../../../packages/chatbox-core/src/ports/testing/session-resource-library-contract'
import { SQLiteSessionRowStore } from '../SQLiteSessionRowStorage'

const connection = vi.hoisted(() => ({ createConnection: vi.fn(), closeConnection: vi.fn() }))
vi.mock('@capacitor-community/sqlite', () => ({
  CapacitorSQLite: {},
  // biome-ignore lint/complexity/useArrowFunction: SQLiteConnection is constructed with new.
  SQLiteConnection: vi.fn(function () {
    return connection
  }),
}))

const databases: NodeSessionRowSqlDatabase[] = []
afterEach(() => {
  while (databases.length) databases.pop()?.close()
})

/** The Capacitor bridge over a real SQLite database, as in the staging tests. */
function capacitorStore() {
  const database = openNodeSessionRowDatabase()
  databases.push(database)
  connection.closeConnection.mockResolvedValue(undefined)
  connection.createConnection.mockResolvedValue({
    open: async () => {},
    execute: async (sql: string) => database.execute(/DELETE FROM/i.test(sql) ? sql.replaceAll('\n', '') : sql),
    query: async (sql: string, values: SessionRowSqlBindValue[]) => ({ values: await database.query(sql, values) }),
    executeSet: async (batch: Array<{ statement: string; values: SessionRowSqlBindValue[] }>) => {
      await database.executeBatch(batch.map((row) => ({ sql: row.statement, params: row.values })))
      return { changes: { changes: 1 } }
    },
  })
  return new SQLiteSessionRowStore()
}

describeSessionResourceLibraryContract('Capacitor SQLite bridge', capacitorStore)

/** One device: a real SQLite file behind the Capacitor bridge, opened by either build. */
function capacitorHarness(): SessionResourceLibraryCompatHarness {
  const database = openNodeSessionRowDatabase()
  databases.push(database)
  const old = new OldBuildSqlDatabase(database)
  const connect = (target: SessionRowSqlDatabase) => ({
    open: async () => {},
    execute: async (sql: string) => target.execute(/DELETE FROM/i.test(sql) ? sql.replaceAll('\n', '') : sql),
    query: async (sql: string, values: SessionRowSqlBindValue[]) => ({ values: await target.query(sql, values) }),
    executeSet: async (batch: Array<{ statement: string; values: SessionRowSqlBindValue[] }>) => {
      await target.executeBatch(batch.map((row) => ({ sql: row.statement, params: row.values })))
      return { changes: { changes: 1 } }
    },
  })
  return {
    async launch(build) {
      connection.closeConnection.mockResolvedValue(undefined)
      connection.createConnection.mockResolvedValue(connect(build === 'old' ? old : database))
      const store = new SQLiteSessionRowStore()
      // Connect now: the connection mock is shared by every store of this module.
      await store.initialize()
      return build === 'old' ? withoutResourceLibrary(store) : store
    },
    failLibraryWrites: (enabled) => setLibraryWriteFailure(database, enabled),
  }
}

describeSessionResourceLibraryCompatContract('Capacitor SQLite bridge', capacitorHarness)
