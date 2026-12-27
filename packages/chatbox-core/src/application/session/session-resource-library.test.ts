import { afterEach, describe, expect, it } from 'vitest'
import { InMemorySessionRecordStore } from '../../persistence/memory-session-record-store'
import { type NodeSessionRowSqlDatabase, openNodeSessionRowDatabase } from '../../persistence/node-sqlite.test-support'
import { SqlSessionRowStore } from '../../persistence/session-row-sql'
import {
  describeSessionResourceLibraryContract,
  file,
  message,
} from '../../ports/testing/session-resource-library-contract'
import { InMemorySessionRowStore } from '../../persistence/memory-session-row-store'
import { RowBackedSessionRepository } from './RowBackedSessionRepository'
import { SessionRowWriteQueue } from './SessionRowWriteQueue'

const databases: NodeSessionRowSqlDatabase[] = []
afterEach(() => {
  while (databases.length) databases.pop()?.close()
})

function sql(readByteBudget: 'bounded' | 'none') {
  const database = openNodeSessionRowDatabase()
  databases.push(database)
  return new SqlSessionRowStore(database, undefined, { readByteBudget })
}

describeSessionResourceLibraryContract('memory', () => new InMemorySessionRowStore())
describeSessionResourceLibraryContract('SQLite native transport (RN)', () => sql('none'))
describeSessionResourceLibraryContract('SQLite bounded bridge transport', () => sql('bounded'))

describe('session resource library SQLite upgrade', () => {
  it('adds the library tables to an existing database and rebuilds from its rows', async () => {
    const database = openNodeSessionRowDatabase()
    databases.push(database)
    const repository = (rows: SqlSessionRowStore) =>
      new RowBackedSessionRepository({
        records: new InMemorySessionRecordStore(),
        rows,
        writes: new SessionRowWriteQueue((_id, operation) => operation()),
      })
    await repository(new SqlSessionRowStore(database)).createSessionRows({ id: 's', name: 'S' }, [
      message('u0', 'user', { files: [file('old.txt', 'file:old')] }),
    ])
    // Reproduce a pre-upgrade database: same rows, no library tables.
    await database.execute(
      'DROP TABLE session_resources; DROP TABLE session_resources_staging; DROP TABLE session_resource_library_state;'
    )
    const upgraded = new SqlSessionRowStore(database)
    expect((await repository(upgraded).readSessionResourceLibrary('s'))?.fileResourceKeys).toEqual(['file:old'])
    expect((await upgraded.readSnapshot('s'))?.rows.messages.map((row) => row.messageId)).toEqual(['u0'])
  })
})
