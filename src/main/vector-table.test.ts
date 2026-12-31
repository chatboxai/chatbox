import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Client } from '@libsql/client'
import { LibSQLVector } from '@mastra/libsql'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createVectorTable, dropUnusedVectorIndexes, getLibSqlVectorClient } from './vector-table'

const tempDirs: string[] = []

function createTempDbPath(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbox-vector-table-'))
  tempDirs.push(dir)
  return path.join(dir, filename)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('vector-table', () => {
  test('createVectorTable creates a LibSQLVector-compatible table without libsql_vector_idx', async () => {
    const dbPath = createTempDbPath('no-index.db')
    const vectorStore = new LibSQLVector({ connectionUrl: `file:${dbPath}` })
    const client = getLibSqlVectorClient(vectorStore)

    await createVectorTable(client, 'kb_1', 3)
    await vectorStore.upsert({
      indexName: 'kb_1',
      ids: ['1_0', '1_1'],
      vectors: [
        [1, 0, 0],
        [0, 1, 0],
      ],
      metadata: [{ text: 'first' }, { text: 'second' }],
    })

    const indexes = await client.execute({
      sql: `SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql LIKE '%libsql_vector_idx%'`,
      args: [],
    })
    expect(indexes.rows).toHaveLength(0)

    const listed = await vectorStore.listIndexes()
    expect(listed).toContain('kb_1')

    const hits = await vectorStore.query({
      indexName: 'kb_1',
      queryVector: [1, 0, 0],
      topK: 2,
    })
    expect(hits.map((hit) => hit.id)).toEqual(['1_0', '1_1'])
    expect(hits[0].metadata?.text).toBe('first')
  })

  test('dropUnusedVectorIndexes drops legacy libsql_vector_idx while preserving query results and normal indexes', async () => {
    const dbPath = createTempDbPath('legacy-index.db')
    const vectorStore = new LibSQLVector({ connectionUrl: `file:${dbPath}` })
    const client = getLibSqlVectorClient(vectorStore)

    await client.execute('CREATE TABLE meta_doc (id INTEGER PRIMARY KEY, title TEXT)')
    await client.execute('CREATE INDEX idx_meta_doc_title ON meta_doc(title)')
    await vectorStore.createIndex({ indexName: 'kb_7', dimension: 3 })
    await vectorStore.upsert({
      indexName: 'kb_7',
      ids: ['7_0', '7_1'],
      vectors: [
        [0.9, 0.1, 0],
        [0, 1, 0],
      ],
      metadata: [{ text: 'alpha' }, { text: 'beta' }],
    })

    const beforeHits = await vectorStore.query({
      indexName: 'kb_7',
      queryVector: [1, 0, 0],
      topK: 2,
    })

    const beforeVectorIndexes = await client.execute({
      sql: `SELECT name FROM sqlite_master WHERE type = 'index' AND sql LIKE '%libsql_vector_idx%'`,
      args: [],
    })
    expect(beforeVectorIndexes.rows).toHaveLength(1)

    const firstDrop = await dropUnusedVectorIndexes(client)
    expect(firstDrop).toEqual({
      droppedIndexes: ['kb_7_vector_idx'],
      vacuumed: true,
    })

    const afterVectorIndexes = await client.execute({
      sql: `SELECT name FROM sqlite_master WHERE type = 'index' AND sql LIKE '%libsql_vector_idx%'`,
      args: [],
    })
    expect(afterVectorIndexes.rows).toHaveLength(0)

    const normalIndexes = await client.execute({
      sql: `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_meta_doc_title'`,
      args: [],
    })
    expect(normalIndexes.rows).toHaveLength(1)

    const afterHits = await vectorStore.query({
      indexName: 'kb_7',
      queryVector: [1, 0, 0],
      topK: 2,
    })
    expect(afterHits).toEqual(beforeHits)

    const secondDrop = await dropUnusedVectorIndexes(client)
    expect(secondDrop).toEqual({
      droppedIndexes: [],
      vacuumed: false,
    })
  })

  test('dropUnusedVectorIndexes logs and swallows VACUUM failures without throwing', async () => {
    const warn = vi.fn()
    const info = vi.fn()
    const execute = vi.fn(async (input: string | { sql: string; args?: unknown[] }) => {
      const sql = typeof input === 'string' ? input : input.sql
      if (sql.includes('sqlite_master')) {
        return { rows: [{ name: 'kb_9_vector_idx' }] }
      }
      if (sql === 'VACUUM') {
        throw new Error('SQLITE_FULL: database or disk is full')
      }
      return { rows: [] }
    })

    const result = await dropUnusedVectorIndexes({ execute } as unknown as Client, { info, warn })
    expect(result).toEqual({
      droppedIndexes: ['kb_9_vector_idx'],
      vacuumed: false,
    })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  test('dropUnusedVectorIndexes skips indexes that fail to drop without aborting startup', async () => {
    const warn = vi.fn()
    const execute = vi.fn(async (input: string | { sql: string; args?: unknown[] }) => {
      const sql = typeof input === 'string' ? input : input.sql
      if (sql.includes('sqlite_master')) {
        return { rows: [{ name: 'kb_1_vector_idx' }, { name: 'kb_2_vector_idx' }] }
      }
      if (sql.includes('kb_1_vector_idx')) {
        throw new Error('SQLITE_BUSY: database is locked')
      }
      return { rows: [] }
    })

    const result = await dropUnusedVectorIndexes({ execute } as unknown as Client, { warn })
    expect(result).toEqual({ droppedIndexes: ['kb_2_vector_idx'], vacuumed: true })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  test('createVectorTable validates table name and dimension', async () => {
    const execute = vi.fn()
    await expect(createVectorTable({ execute } as unknown as Client, 'kb_1; DROP TABLE x', 3)).rejects.toThrow()
    await expect(createVectorTable({ execute } as unknown as Client, 'kb_1', 0)).rejects.toThrow()
    expect(execute).not.toHaveBeenCalled()
  })
})
