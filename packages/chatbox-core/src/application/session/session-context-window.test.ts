import { afterEach } from 'vitest'
import { type NodeSessionRowSqlDatabase, openNodeSessionRowDatabase } from '../../persistence/node-sqlite.test-support'
import { SqlSessionRowStore } from '../../persistence/session-row-sql'
import { describeSessionContextWindowContract } from '../../ports/testing/session-context-window-contract'
import { InMemorySessionRowStore } from '../../persistence/memory-session-row-store'

const databases: NodeSessionRowSqlDatabase[] = []
afterEach(() => {
  while (databases.length) databases.pop()?.close()
})

/** A SQLite store whose row reads are counted, so tests can see whether a read walks the path. */
function sql(readByteBudget: 'bounded' | 'none') {
  const database = openNodeSessionRowDatabase()
  databases.push(database)
  let rows = 0
  const query = database.query.bind(database)
  database.query = (async (...args: Parameters<typeof query>) => {
    const result = await query(...args)
    rows += result.length
    return result
  }) as typeof database.query
  return {
    rows: new SqlSessionRowStore(database, undefined, { readByteBudget }),
    residentGraph: true,
    storageReads: () => rows,
  }
}

describeSessionContextWindowContract('memory', () => ({ rows: new InMemorySessionRowStore(), residentGraph: false }))
describeSessionContextWindowContract('SQLite native transport (RN)', () => sql('none'))
describeSessionContextWindowContract('SQLite bounded bridge transport', () => sql('bounded'))
