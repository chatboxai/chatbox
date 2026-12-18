import { beforeEach, expect, it, vi } from 'vitest'
import { rendererBackupService } from './renderer-backup'

const mocks = vi.hoisted(() => ({
  importSessionFile: vi.fn(),
  importHtmlFile: vi.fn(),
  dispose: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock('@chatbox/core/application/session', () => ({ SessionRowMigration: class {}, SessionRowWriteQueue: class {} }))
vi.mock('@chatbox/core/backup-export', () => ({ exportBackupStream: vi.fn() }))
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
  default: { type: 'web', getSessionRowStore: () => ({}), getSessionMetaStorage: () => ({}) },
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
  mocks.refresh.mockResolvedValue(undefined)
})

it('aborts single-session import and waits for cleanup in cancelAndWait', async () => {
  let receivedSignal: AbortSignal | undefined
  let resolveDispose!: () => void
  const disposePromise = new Promise<void>((resolve) => {
    resolveDispose = resolve
  })
  mocks.dispose.mockReturnValue(disposePromise)

  mocks.importSessionFile.mockImplementation(
    ({ signal }: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        receivedSignal = signal
        signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
  )

  const file = new File(['{}'], 'rp.jsonl')
  const importPromise = rendererBackupService.importSessionFile(file, 'chatbox-session-jsonl')
  const importSettled = expect(importPromise).rejects.toThrow('Aborted')
  expect(rendererBackupService.isActive()).toBe(true)

  let cancelSettled = false
  const cancelPromise = rendererBackupService.cancelAndWait().then(() => {
    cancelSettled = true
  })

  expect(receivedSignal?.aborted).toBe(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(cancelSettled).toBe(false)
  expect(rendererBackupService.isActive()).toBe(true)

  resolveDispose()
  await importSettled
  await cancelPromise
  expect(cancelSettled).toBe(true)
  expect(rendererBackupService.isActive()).toBe(false)
})
