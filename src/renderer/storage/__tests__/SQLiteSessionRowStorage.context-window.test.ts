import type { SessionRowSqlBindValue } from '@chatbox/core'
import { afterEach, vi } from 'vitest'
import {
  type NodeSessionRowSqlDatabase,
  openNodeSessionRowDatabase,
} from '../../../../packages/chatbox-core/src/persistence/node-sqlite.test-support'
import { describeSessionContextWindowContract } from '../../../../packages/chatbox-core/src/ports/testing/session-context-window-contract'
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

/** The Capacitor bridge over a real SQLite database; every row crossing the bridge is counted. */
function capacitorStore() {
  const database = openNodeSessionRowDatabase()
  databases.push(database)
  let rows = 0
  connection.closeConnection.mockResolvedValue(undefined)
  connection.createConnection.mockResolvedValue({
    open: async () => {},
    execute: async (sql: string) => database.execute(/DELETE FROM/i.test(sql) ? sql.replaceAll('\n', '') : sql),
    query: async (sql: string, values: SessionRowSqlBindValue[]) => {
      const result = await database.query(sql, values)
      rows += result.length
      return { values: result }
    },
    executeSet: async (batch: Array<{ statement: string; values: SessionRowSqlBindValue[] }>) => {
      await database.executeBatch(batch.map((row) => ({ sql: row.statement, params: row.values })))
      return { changes: { changes: 1 } }
    },
  })
  return { rows: new SQLiteSessionRowStore(), residentGraph: true, storageReads: () => rows }
}

describeSessionContextWindowContract('Capacitor SQLite bridge', capacitorStore)
