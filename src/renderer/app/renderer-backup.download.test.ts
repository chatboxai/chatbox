import { beforeEach, expect, it, vi } from 'vitest'
import { rendererBackupService } from './renderer-backup'

const mocks = vi.hoisted(() => ({
  exportStream: vi.fn(),
  exportFile: vi.fn(),
  importSessionFile: vi.fn(),
  importHtmlFile: vi.fn(),
  dispose: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock('@chatbox/core/application/session', () => ({ SessionRowMigration: class {}, SessionRowWriteQueue: class {} }))
vi.mock('@chatbox/core/backup-export', () => ({ exportBackupStream: mocks.exportStream }))
vi.mock('@chatbox/core/backup-host', () => ({
  cleanupBackupImport: vi.fn(),
  commitBackupSettings: vi.fn(),
  createBackupExportSource: vi.fn(),
  createBackupImportTarget: vi.fn(),
}))
vi.mock('@chatbox/core/backup-import', () => ({ importBackup: vi.fn() }))
vi.mock('@chatbox/core/importers/deepseek', () => ({ importDeepSeekArchive: vi.fn() }))
vi.mock('@chatbox/core/importers/chat-attachment', () => ({
  importChatboxSessionFile: mocks.importSessionFile,
  importChatboxHtmlFile: mocks.importHtmlFile,
}))
vi.mock('@/adapters/backup-resources', () => ({ createRendererBackupResources: () => ({}) }))
vi.mock('@/adapters/CurrentSessionRecordStore', () => ({ CurrentSessionRecordStore: class {} }))
vi.mock('@/platform', () => ({
  default: {
    type: 'web',
    exporter: { exportStreamingFile: mocks.exportFile },
    getSessionRowStore: () => ({}),
    getSessionMetaStorage: () => ({}),
  },
}))
vi.mock('@/storage/BackupWorkspace', () => ({
  IndexedDBBackupWorkspace: class {
    dispose = mocks.dispose
  },
}))
vi.mock('@/stores/memoryRuntime', () => ({
  reloadCopilotDefinitions: vi.fn(),
  rendererMemoryService: { reload: vi.fn() },
}))
vi.mock('./renderer-application', () => ({
  rendererApplication: {
    settings: { getSettings: () => ({}), reloadFromStorage: vi.fn() },
    sessions: { reloadFromStorage: mocks.refresh },
    queryClient: { resetQueries: () => Promise.resolve() },
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.dispose.mockResolvedValue(undefined)
})

it('returns the prepared file without clicking an anchor after asynchronous archive creation', async () => {
  const archived = { archiveId: 'archive', complete: { counts: { warning: 0 } }, cleanupPending: false }
  const pendingDownload = { filename: 'backup.zip', blob: new Blob(['archive'], { type: 'application/zip' }) }
  mocks.exportStream.mockImplementation(async function* () {
    await Promise.resolve()
    yield new Uint8Array([1, 2])
    return archived
  })
  mocks.exportFile.mockImplementation(async (_name: string, chunks: () => AsyncGenerator<Uint8Array>) => {
    for await (const _chunk of chunks()) {
      await Promise.resolve()
    }
    return { boundedMemory: false, pendingDownload }
  })
  const result = await rendererBackupService.export({
    sessions: true,
    settings: false,
    copilots: false,
    credentials: false,
  })
  expect(result).toMatchObject({ ...archived, pendingDownload })
  expect(mocks.dispose).toHaveBeenCalledOnce()
  expect(rendererBackupService.isActive()).toBe(false)
})
