import { describe, expect, it, vi } from 'vitest'
import type { SessionRowIterationRequest } from '../../ports/session-row-transfer'
import { InMemorySessionRecordStore } from '../../persistence/memory-session-record-store'
import { InMemorySessionRowStore } from '../../persistence/memory-session-row-store'
import type { Message } from '../../types'
import { RowBackedSessionRepository } from './RowBackedSessionRepository'
import { SessionRowWriteQueue } from './SessionRowWriteQueue'

const message = (id: string, role: Message['role'], files: string[] = []): Message => ({
  id,
  role,
  contentParts: [{ type: 'text', text: id }],
  timestamp: 1,
  ...(files.length
    ? { files: files.map((key) => ({ id: `id-${key}`, name: `${key}.txt`, fileType: 'text/plain', storageKey: key })) }
    : {}),
})

function deferred() {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function setup() {
  const records = new InMemorySessionRecordStore()
  const rows = new InMemorySessionRowStore()
  const writes = new SessionRowWriteQueue((_id, operation) => operation())
  const repository = new RowBackedSessionRepository({ records, rows, writes })
  await repository.createSessionRows({ id: 's', name: 'S' }, [message('u0', 'user', ['file:old'])])
  return { records, rows, writes, repository }
}

/** Holds every rebuild scan at its start until released. */
function gateScans(rows: InMemorySessionRowStore) {
  const started = deferred()
  const release = deferred()
  const iterate = rows.iterateRows.bind(rows)
  const scan = vi.spyOn(rows, 'iterateRows').mockImplementation(async function* (request: SessionRowIterationRequest) {
    started.resolve()
    await release.promise
    yield* iterate(request)
  })
  return { scan, started: started.promise, release: release.resolve }
}

async function verifiedRevision(rows: InMemorySessionRowStore) {
  return (await rows.readResourceLibrary('s'))?.verifiedRevision ?? null
}

describe('session open preparation', () => {
  it('shares one rebuild between concurrent opens of the same session', async () => {
    const { rows, repository } = await setup()
    const gate = gateScans(rows)
    const first = vi.fn()
    const second = vi.fn()
    const opens = [
      repository.prepareSessionForOpen({ sessionId: 's', onPreparing: first }),
      repository.prepareSessionForOpen({ sessionId: 's', onPreparing: second }),
    ]
    await gate.started
    gate.release()
    await Promise.all(opens)
    expect(gate.scan).toHaveBeenCalledOnce()
    expect(first).toHaveBeenCalledOnce()
    expect(second).toHaveBeenCalledOnce()
    expect(await verifiedRevision(rows)).toBe(await rows.getRevision('s'))
  })

  it('cancels the rebuild when the only opener leaves, and a later open rebuilds again', async () => {
    const { rows, repository } = await setup()
    const gate = gateScans(rows)
    const abort = new AbortController()
    const open = repository.prepareSessionForOpen({ sessionId: 's', signal: abort.signal })
    await gate.started
    abort.abort()
    await expect(open).rejects.toMatchObject({ name: 'AbortError' })
    gate.release()
    await vi.waitFor(async () => expect(await verifiedRevision(rows)).toBeNull())
    gate.scan.mockRestore()
    await repository.prepareSessionForOpen({ sessionId: 's' })
    expect(await verifiedRevision(rows)).toBe(await rows.getRevision('s'))
  })

  it('keeps the shared rebuild running for an opener that stays when another one leaves', async () => {
    const { rows, repository } = await setup()
    const gate = gateScans(rows)
    const leaving = new AbortController()
    const left = repository.prepareSessionForOpen({ sessionId: 's', signal: leaving.signal })
    const staying = repository.prepareSessionForOpen({ sessionId: 's' })
    await gate.started
    leaving.abort()
    await expect(left).rejects.toMatchObject({ name: 'AbortError' })
    gate.release()
    await staying
    expect(gate.scan).toHaveBeenCalledOnce()
    expect(await verifiedRevision(rows)).toBe(await rows.getRevision('s'))
  })

  it('surfaces a failed rebuild and succeeds when the open is retried', async () => {
    const { rows, repository } = await setup()
    const scan = vi.spyOn(rows, 'iterateRows').mockImplementationOnce(async function* () {
      yield* []
      throw new Error('disk read failed')
    })
    await expect(repository.prepareSessionForOpen({ sessionId: 's' })).rejects.toThrow('disk read failed')
    expect(await verifiedRevision(rows)).toBeNull()
    await repository.prepareSessionForOpen({ sessionId: 's' })
    expect(scan).toHaveBeenCalledTimes(2)
    expect(await verifiedRevision(rows)).toBe(await rows.getRevision('s'))
  })

  it('never stamps a library for a revision that changed during the rebuild', async () => {
    const { rows, repository } = await setup()
    const gate = gateScans(rows)
    const open = repository.prepareSessionForOpen({ sessionId: 's' })
    await gate.started
    const snapshot = await rows.readSnapshot('s')
    if (!snapshot) throw new Error('Missing snapshot')
    const imported = structuredClone(snapshot)
    imported.revision += 1
    imported.rows.messages[0].message = message('u0', 'user', ['file:imported'])
    await rows.writeRows(imported, snapshot.revision)
    gate.release()
    await open
    const library = await rows.readResourceLibrary('s')
    expect(library?.verifiedRevision).toBe(imported.revision)
    expect(library?.entries.map((entry) => entry.storageKey)).toContain('file:imported')
  })

  it('lets a send that starts during the open join the running rebuild instead of scanning again', async () => {
    const { rows, repository } = await setup()
    const gate = gateScans(rows)
    const open = repository.prepareSessionForOpen({ sessionId: 's' })
    await gate.started
    const send = repository.executeSessionCommand('s', { type: 'append', messages: [message('u1', 'user')] })
    gate.release()
    await Promise.all([open, send])
    expect(gate.scan).toHaveBeenCalledOnce()
    expect(await verifiedRevision(rows)).toBe(await rows.getRevision('s'))
  })

  it('reports preparation while a whole-session record from before row storage is migrated', async () => {
    const { records, repository } = await setup()
    await records.setRecord({ id: 'legacy', name: 'Before upgrade', type: 'chat', messages: [message('m', 'user')] })
    const preparing = vi.fn()
    await repository.prepareSessionForOpen({ sessionId: 'legacy', onPreparing: preparing })
    expect(preparing).toHaveBeenCalled()
    expect((await repository.getSessionHeader('legacy'))?.header.name).toBe('Before upgrade')
  })

  it('reports the migration even when a concurrent header read performs it', async () => {
    const { records, repository } = await setup()
    await records.setRecord({ id: 'legacy', name: 'Before upgrade', type: 'chat', messages: [message('m', 'user')] })
    const preparing = vi.fn()
    const header = repository.getSessionHeader('legacy')
    const open = repository.prepareSessionForOpen({ sessionId: 'legacy', onPreparing: preparing })
    await Promise.all([header, open])
    expect(preparing).toHaveBeenCalledOnce()
  })

  it('does not report preparation for a session that does not exist', async () => {
    const { repository } = await setup()
    const preparing = vi.fn()
    await repository.prepareSessionForOpen({ sessionId: 'missing', onPreparing: preparing })
    expect(preparing).not.toHaveBeenCalled()
  })
})
