import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAPACITOR_IMAGE_GENERATION_SCHEMA_SQL } from '@chatbox/core'
import type { ImageGeneration } from '@shared/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openNodeSessionRowDatabase } from '../../../../packages/chatbox-core/src/persistence/node-sqlite.test-support'
import { SQLiteImageGenerationStorage } from '../SQLiteImageGenerationStorage'

const mockDatabase = vi.hoisted(() => ({
  open: vi.fn(),
  execute: vi.fn(),
  run: vi.fn(),
  query: vi.fn(),
}))

const mockConnection = vi.hoisted(() => ({
  closeConnection: vi.fn(),
  createConnection: vi.fn(),
}))

vi.mock('@capacitor-community/sqlite', () => ({
  CapacitorSQLite: {},
  // biome-ignore lint/complexity/useArrowFunction: SQLiteConnection is constructed with new.
  SQLiteConnection: vi.fn(function () {
    return mockConnection
  }),
}))

const source = {
  type: 'chatbox_cli' as const,
  sessionId: 'session-1',
  toolCallId: 'tool-1',
}

function makeRecord(overrides: Partial<ImageGeneration> = {}): ImageGeneration {
  return {
    id: 'record-1',
    prompt: 'red fox',
    referenceImages: [],
    generatedImages: [],
    createdAt: 1_000,
    model: {
      provider: 'chatbox-ai',
      modelId: 'manifest-image',
    },
    status: 'pending',
    taskId: 'task-1',
    source,
    ...overrides,
  }
}

function makeRow(record: ImageGeneration): Record<string, unknown> {
  return {
    id: record.id,
    prompt: record.prompt,
    reference_images: JSON.stringify(record.referenceImages),
    generated_images: JSON.stringify(record.generatedImages),
    generated_image_thumbnails: null,
    created_at: record.createdAt,
    model_provider: record.model.provider,
    model_id: record.model.modelId,
    dalle_style: null,
    image_generate_num: null,
    status: record.status,
    parent_id: null,
    error: null,
    error_code: null,
    error_item_uuid: null,
    task_id: record.taskId,
    aspect_ratio: null,
    source: JSON.stringify(record.source),
    task_finished: record.taskFinished ? 1 : null,
  }
}

describe('SQLiteImageGenerationStorage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockConnection.createConnection.mockResolvedValue(mockDatabase)
    mockDatabase.open.mockResolvedValue(undefined)
    mockDatabase.execute.mockResolvedValue({ changes: { changes: 0 } })
    mockDatabase.run.mockResolvedValue({ changes: { changes: 1 } })
    mockDatabase.query.mockResolvedValue({ values: [] })
  })

  it('permits a fresh attempt on the same store after an open failure', async () => {
    const store = new SQLiteImageGenerationStorage()
    const failure = new Error('Cannot open the DB')
    mockDatabase.open.mockRejectedValueOnce(failure)
    const first = store.initialize()
    expect(store.initialize()).toBe(first)
    await expect(first).rejects.toBe(failure)
    await expect(store.initialize()).resolves.toBeUndefined()
    await store.initialize()
    expect(mockDatabase.open).toHaveBeenCalledTimes(2)
  })

  it('waits for the previous connection to close', async () => {
    let release = () => {}
    mockConnection.closeConnection.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve
      })
    )
    const init = new SQLiteImageGenerationStorage().initialize()
    await Promise.resolve()
    const early = mockConnection.createConnection.mock.calls.length
    release()
    await init
    expect(early).toBe(0)
    expect(mockConnection.createConnection).toHaveBeenCalledOnce()
  })

  it('retries a locked column migration on the next write after the lock clears', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'image-migration-'))
    const path = join(directory, 'images.db')
    const db = openNodeSessionRowDatabase(path)
    const reader = openNodeSessionRowDatabase(path)
    try {
      await db.execute(CAPACITOR_IMAGE_GENERATION_SCHEMA_SQL)
      await db.execute('ALTER TABLE image_generation DROP COLUMN task_finished')
      await reader.execute('BEGIN; SELECT * FROM image_generation;')
      mockConnection.createConnection.mockResolvedValue({
        open: mockDatabase.open,
        execute: (sql: string) => db.execute(sql),
        query: async (sql: string, params: string[]) => ({ values: await db.query(sql, params) }),
        run: (sql: string, params: (string | number | null)[]) => db.query(sql, params),
      })
      const store = new SQLiteImageGenerationStorage()
      await expect(store.initialize()).rejects.toThrow('database is locked')
      await reader.execute('ROLLBACK')
      const record = makeRecord({ taskFinished: true })
      await store.create(record)
      await expect(store.getById(record.id)).resolves.toMatchObject({ taskFinished: true })
    } finally {
      reader.close()
      db.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('adds the source column for existing mobile databases', async () => {
    const storage = new SQLiteImageGenerationStorage()

    await storage.initialize()

    expect(mockDatabase.execute).toHaveBeenCalledWith('ALTER TABLE image_generation ADD COLUMN source TEXT')
  })

  it('persists and restores the CLI source', async () => {
    const storage = new SQLiteImageGenerationStorage()
    const record = makeRecord()

    await storage.create(record)

    expect(mockDatabase.run).toHaveBeenCalledWith(expect.stringContaining('aspect_ratio, source'), [
      'record-1',
      'red fox',
      '[]',
      '[]',
      null,
      1_000,
      'chatbox-ai',
      'manifest-image',
      null,
      null,
      'pending',
      null,
      null,
      null,
      null,
      'task-1',
      null,
      JSON.stringify(source),
      null,
    ])

    mockDatabase.query.mockResolvedValueOnce({ values: [makeRow(record)] })

    await expect(storage.getById(record.id)).resolves.toMatchObject({ source })
  })

  it('preserves the CLI source when updating a record', async () => {
    const storage = new SQLiteImageGenerationStorage()
    const record = makeRecord()
    await storage.initialize()
    mockDatabase.query.mockResolvedValueOnce({ values: [makeRow(record)] })

    await expect(storage.update(record.id, { status: 'generating' })).resolves.toMatchObject({
      status: 'generating',
      source,
    })

    expect(mockDatabase.run).toHaveBeenCalledWith(expect.stringContaining('aspect_ratio = ?, source = ?'), [
      'red fox',
      '[]',
      '[]',
      null,
      1_000,
      'chatbox-ai',
      'manifest-image',
      null,
      null,
      'generating',
      null,
      null,
      null,
      null,
      'task-1',
      null,
      JSON.stringify(source),
      null,
      'record-1',
    ])
  })

  it('adds the task_finished column and round-trips the finished mark', async () => {
    const storage = new SQLiteImageGenerationStorage()
    await storage.initialize()
    expect(mockDatabase.execute).toHaveBeenCalledWith('ALTER TABLE image_generation ADD COLUMN task_finished INTEGER')

    const record = makeRecord({ status: 'error', taskFinished: true })
    await storage.create(record)
    expect(mockDatabase.run).toHaveBeenLastCalledWith(
      expect.stringContaining('source, task_finished'),
      expect.arrayContaining([1])
    )
    mockDatabase.query.mockResolvedValueOnce({ values: [makeRow(record)] })
    await expect(storage.getById(record.id)).resolves.toMatchObject({ taskFinished: true })

    mockDatabase.query.mockResolvedValueOnce({ values: [makeRow(makeRecord({ status: 'error' }))] })
    await expect(storage.getById(record.id)).resolves.toMatchObject({ taskFinished: undefined })
  })
})
