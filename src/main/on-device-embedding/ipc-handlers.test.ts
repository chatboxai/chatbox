import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ON_DEVICE_EMBEDDING_MODEL_STRING } from '../../shared/on-device-embedding'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const download = vi.hoisted(() => vi.fn())
const remove = vi.hoisted(() => vi.fn())
const installed = vi.hoisted(() => vi.fn())
const stopWorker = vi.hoisted(() => vi.fn())
const execute = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
}))
vi.mock('../main-fetch', () => ({ desktopSessionFetch: vi.fn() }))
vi.mock('../util', () => ({ getLogger: () => ({ error: vi.fn() }) }))
vi.mock('../knowledge-base/db', () => ({ getDatabase: () => ({ execute }) }))
vi.mock('./process', () => ({ stopEmbeddingWorker: stopWorker }))
vi.mock('./model', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./model')>()),
  getOnDeviceEmbeddingDirs: () => ({ modelDir: '/models/e5', runtimeDir: '/models/ort' }),
  isOnDeviceEmbeddingInstalled: installed,
  downloadOnDeviceEmbeddingModel: download,
  removeOnDeviceEmbeddingModel: remove,
}))

import { registerOnDeviceEmbeddingHandlers } from './ipc-handlers'

function sender() {
  return { send: vi.fn(), isDestroyed: () => false }
}

function invoke(channel: string, webContents = sender()) {
  return handlers.get(`on-device-embedding:${channel}`)?.({ sender: webContents })
}

/** Starts a download that stays running until the returned `finish` is called. */
function startDownload() {
  let reportProgress: (fraction: number) => void = () => {}
  let finish: (error?: Error) => void = () => {}
  download.mockImplementationOnce((_fetch, _dirs, onProgress: (fraction: number) => void) => {
    reportProgress = onProgress
    return new Promise<void>((resolve, reject) => {
      finish = (error) => (error ? reject(error) : resolve())
    })
  })
  return { reportProgress: (fraction: number) => reportProgress(fraction), finish: (error?: Error) => finish(error) }
}

beforeEach(() => {
  download.mockReset()
  remove.mockReset()
  stopWorker.mockReset()
  installed.mockReset().mockResolvedValue(false)
  registerOnDeviceEmbeddingHandlers(Promise.resolve(true))
  execute.mockReset().mockResolvedValue({ rows: [{ count: 0 }] })
})

describe('on-device-embedding:status', () => {
  it('supports Windows ARM64 when the knowledge base is available', async () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' }, arch: { value: 'arm64' } }))
    try {
      expect(await invoke('status')).toEqual({ supported: true, installed: false })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports the installed state and a running download', async () => {
    expect(await invoke('status')).toEqual({ supported: true, installed: false })
    const running = startDownload()
    const result = invoke('download')
    running.reportProgress(0.4)
    expect(await invoke('status')).toEqual({ supported: true, installed: false, downloadProgress: 0.4 })
    running.finish()
    await result
  })

  it('reports devices without knowledge bases as unsupported', async () => {
    registerOnDeviceEmbeddingHandlers(Promise.resolve(false))
    expect(await invoke('status')).toEqual({ supported: false, installed: false })
  })
})

describe('on-device-embedding:download', () => {
  it('shares one download and sends its progress to every waiting window', async () => {
    const running = startDownload()
    const first = sender()
    const second = sender()
    const results = [invoke('download', first), invoke('download', second)]
    running.reportProgress(0.5)
    running.finish()
    expect(await Promise.all(results)).toEqual([{}, {}])
    expect(download).toHaveBeenCalledTimes(1)
    for (const window of [first, second]) {
      expect(window.send).toHaveBeenCalledWith('on-device-embedding:download-progress', 0.5)
    }
  })

  it('returns the download error', async () => {
    const running = startDownload()
    const result = invoke('download')
    running.finish(new Error("Couldn't download the on-device embedding model (huggingface.co: HTTP 404)"))
    expect(await result).toEqual({
      error: "Couldn't download the on-device embedding model (huggingface.co: HTTP 404)",
    })
  })
})

describe('on-device-embedding:delete', () => {
  it('keeps a model that knowledge bases use', async () => {
    execute.mockResolvedValue({ rows: [{ count: 2 }] })
    expect(await invoke('delete')).toEqual({ usedBy: 2 })
    expect(execute).toHaveBeenCalledWith('SELECT COUNT(*) AS count FROM knowledge_base WHERE embedding_model = ?', [
      ON_DEVICE_EMBEDDING_MODEL_STRING,
    ])
    expect(remove).not.toHaveBeenCalled()
  })

  it('keeps the files while they download', async () => {
    const running = startDownload()
    const result = invoke('download')
    expect(await invoke('delete')).toEqual({ error: 'The model is still downloading' })
    expect(remove).not.toHaveBeenCalled()
    running.finish()
    await result
  })

  it('stops the embedding process before removing the files', async () => {
    remove.mockImplementation(() => {
      expect(stopWorker).toHaveBeenCalled()
      return Promise.resolve()
    })
    expect(await invoke('delete')).toEqual({})
    expect(remove).toHaveBeenCalledWith({ modelDir: '/models/e5', runtimeDir: '/models/ort' })
  })
})

/** A promise and the function that settles it, for holding an operation at an await point. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

describe('downloading and deleting', () => {
  it('refuses a download while a deletion checks knowledge bases, then allows it', async () => {
    const query = deferred<{ rows: { count: number }[] }>()
    execute.mockReturnValueOnce(query.promise)
    const deletion = invoke('delete')
    expect(await invoke('download')).toEqual({ error: 'The model is being deleted' })
    expect(download).not.toHaveBeenCalled()

    query.resolve({ rows: [{ count: 0 }] })
    expect(await deletion).toEqual({})
    download.mockResolvedValueOnce(undefined)
    expect(await invoke('download')).toEqual({})
  })

  it('refuses a download and a second deletion while files are being removed', async () => {
    const removal = deferred<void>()
    remove.mockReturnValueOnce(removal.promise)
    const deletion = invoke('delete')
    await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(1))
    expect(await invoke('download')).toEqual({ error: 'The model is being deleted' })
    expect(await invoke('delete')).toEqual({ error: 'The model is being deleted' })
    expect(download).not.toHaveBeenCalled()
    expect(remove).toHaveBeenCalledTimes(1)

    removal.resolve()
    expect(await deletion).toEqual({})
    expect(await invoke('status')).toEqual({ supported: true, installed: false })
  })
})
