import type { Client } from '@libsql/client'
import type { LibSQLVector } from '@mastra/libsql'

const SQL_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

interface VectorStoreWithTurso {
  turso: Client
}

interface VectorTableLogger {
  info?: (...args: unknown[]) => void
  warn?: (...args: unknown[]) => void
}

function assertValidSqlIdentifier(identifier: string, label: string): string {
  if (!SQL_IDENTIFIER_PATTERN.test(identifier)) {
    throw new Error(`Invalid ${label}: ${identifier}`)
  }
  return identifier
}

export function getLibSqlVectorClient(vectorStore: LibSQLVector): Client {
  return (vectorStore as unknown as VectorStoreWithTurso).turso
}

export async function createVectorTable(client: Client, tableName: string, dimension: number): Promise<void> {
  if (!Number.isInteger(dimension) || dimension <= 0) {
    throw new Error('Dimension must be a positive integer')
  }
  const safeTableName = assertValidSqlIdentifier(tableName, 'vector table name')
  await client.execute({
    sql: `
      CREATE TABLE IF NOT EXISTS ${safeTableName} (
        id SERIAL PRIMARY KEY,
        vector_id TEXT UNIQUE NOT NULL,
        embedding F32_BLOB(${dimension}),
        metadata TEXT DEFAULT '{}'
      );
    `,
    args: [],
  })
}

export async function dropUnusedVectorIndexes(
  client: Client,
  logger?: VectorTableLogger
): Promise<{ droppedIndexes: string[]; vacuumed: boolean }> {
  const rs = await client.execute({
    sql: `SELECT name FROM sqlite_master WHERE type = 'index' AND sql LIKE '%libsql_vector_idx%'`,
    args: [],
  })
  const indexNames = rs.rows.map((row) => String(row.name ?? '')).filter((name) => SQL_IDENTIFIER_PATTERN.test(name))

  if (indexNames.length === 0) {
    return { droppedIndexes: [], vacuumed: false }
  }

  const droppedIndexes: string[] = []
  for (const indexName of indexNames) {
    try {
      await client.execute({
        sql: `DROP INDEX IF EXISTS ${indexName}`,
        args: [],
      })
      droppedIndexes.push(indexName)
    } catch (error) {
      logger?.warn?.(`[VectorTable] Failed to drop unused vector index ${indexName}:`, error)
    }
  }

  if (droppedIndexes.length === 0) {
    return { droppedIndexes, vacuumed: false }
  }

  logger?.info?.(`[VectorTable] Dropped ${droppedIndexes.length} unused libsql_vector_idx index(es)`)

  let vacuumed = false
  try {
    await client.execute({ sql: 'VACUUM', args: [] })
    vacuumed = true
  } catch (error) {
    logger?.warn?.('[VectorTable] VACUUM failed after dropping unused vector indexes:', error)
  }

  return { droppedIndexes, vacuumed }
}
