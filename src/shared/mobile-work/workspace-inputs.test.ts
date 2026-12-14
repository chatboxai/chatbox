import { InMemoryBlobStorage } from '@chatbox/core/testing'
import { describe, expect, it, vi } from 'vitest'
import { collectCompactedAttachments, describeCompactedAttachments } from '../context/attachments'
import { textToBase64 } from '../utils/base64'
import {
  type AttachmentMessage,
  collectWorkspaceInputs,
  describeUnplacedLibraryFiles,
  planWorkspaceInputs,
  WorkspaceAttachmentCapacityError,
  workspaceInputPath,
  workspaceLibraryPath,
} from './workspace-inputs'
import { MAX_WORKSPACE_BYTES, MAX_WORKSPACE_FILE_BYTES, MAX_WORKSPACE_FILES } from './workspace-path'

it('preflights streamed attachment facts and new-message images without conversation text', async () => {
  const blobs = new InMemoryBlobStorage()
  await blobs.set('raw', 'data:text/plain;base64,YQ==')
  await blobs.set('photo', 'data:image/png;base64,Yg==')
  async function* references(): AsyncGenerator<AttachmentMessage> {
    yield { files: [{ id: 'f', name: 'file.txt', storageKey: 'parsed', rawStorageKey: 'raw' }], contentParts: [] }
    yield { contentParts: [{ type: 'image', storageKey: 'photo' }] }
    yield { contentParts: [{ type: 'image', storageKey: 'photo' }] }
  }
  const result = await collectWorkspaceInputs({}, references(), blobs, async () => 'image-hash')
  expect(result).toEqual({ 'input/66-file.txt': { base64: 'YQ==' }, 'input/image-image-hash.png': { base64: 'Yg==' } })
})

it('does not return a partial workspace when the metadata source fails at completion', async () => {
  async function* references(): AsyncGenerator<AttachmentMessage> {
    yield { contentParts: [] }
    throw new Error('Session changed')
  }
  await expect(collectWorkspaceInputs({}, references(), new InMemoryBlobStorage(), async () => 'hash')).rejects.toThrow(
    'Session changed'
  )
})

it('seeds the files a compaction summary references at the path its reference names', async () => {
  const blobs = new InMemoryBlobStorage()
  await blobs.set('raw-report', 'data:text/csv;base64,YQ==')
  const report = {
    id: 'report',
    name: 'report.csv',
    fileType: 'text/csv',
    storageKey: 'parsed',
    rawStorageKey: 'raw-report',
  }

  const seeded = await collectWorkspaceInputs(
    {},
    [{ compactedFiles: [report], contentParts: [] }],
    blobs,
    async () => ''
  )
  const reference = describeCompactedAttachments({ compactedFiles: [report] }, { workspacePath: workspaceInputPath })

  const path = workspaceInputPath(report)
  expect(Object.keys(seeded)).toEqual([path])
  expect(reference).toContain(`<WORKSPACE_PATH>${path}</WORKSPACE_PATH>`)
})

it('leaves offloaded tool results a compaction summary covers out of the workspace', async () => {
  const blobs = new InMemoryBlobStorage()
  await blobs.set('tool-result:session:tc-1', 'large result')
  const { compactedFiles = [] } = collectCompactedAttachments([
    {
      id: 'assistant',
      role: 'assistant',
      contentParts: [
        {
          type: 'tool-call',
          state: 'result',
          toolCallId: 'tc-1',
          toolName: 'web_fetch',
          args: {},
          result: 'preview',
          resultStorageKey: 'tool-result:session:tc-1',
        },
      ],
    },
  ])

  const seeded = await collectWorkspaceInputs({}, [{ compactedFiles, contentParts: [] }], blobs, async () => '')

  expect(compactedFiles).toHaveLength(1)
  expect(seeded).toEqual({})
  expect(describeCompactedAttachments({ compactedFiles }, { workspacePath: workspaceInputPath })).not.toContain(
    'WORKSPACE_PATH'
  )
})

describe('session library inputs', () => {
  const base64 = (bytes: number) => Buffer.alloc(bytes).toString('base64')
  const window = (files: AttachmentMessage['files']): AttachmentMessage[] => [{ files, contentParts: [] }]

  it('seeds a library file that is outside the window and shares the window copy of the same upload', async () => {
    const blobs = new InMemoryBlobStorage()
    await blobs.set('raw-report', 'data:text/csv;base64,YQ==')
    await blobs.set('parsed-old', 'old notes')
    const report = { id: 'report', name: 'report.csv', storageKey: 'parsed-report', rawStorageKey: 'raw-report' }
    const old = { id: 'old', name: 'old.txt', storageKey: 'parsed-old' }

    const seeded = await collectWorkspaceInputs({}, window([report]), blobs, async () => '', [report, old])

    expect(seeded).toEqual({
      'input/7265706f7274-report.csv': { base64: 'YQ==' },
      'input/library/6f6c64-old.txt': { base64: textToBase64('old notes') },
    })
    expect(Object.keys(seeded)).toEqual([workspaceInputPath(report), workspaceLibraryPath(old)])
  })

  it('leaves offloaded tool results and library files without stored content out of the workspace', async () => {
    const blobs = new InMemoryBlobStorage()
    await blobs.set('tool-result:s:tc', 'large result')
    const seeded = await collectWorkspaceInputs({}, [], blobs, async () => '', [
      { name: 'result', storageKey: 'tool-result:s:tc' },
      { id: 'missing', name: 'missing.txt', storageKey: 'gone' },
      { id: 'local', name: 'local.txt', storageKey: '' },
    ])
    expect(seeded).toEqual({})
  })

  it('skips library files that do not fit while the window keeps its capacity error', async () => {
    const blobs = new InMemoryBlobStorage()
    const half = `data:application/octet-stream;base64,${base64(MAX_WORKSPACE_BYTES / 2)}`
    await blobs.set('one', half)
    await blobs.set('two', half)
    await blobs.set('three', half)
    await blobs.set('small', 'data:text/plain;base64,YQ==')
    const one = { id: 'one', name: 'one.bin', storageKey: 'one' }
    const two = { id: 'two', name: 'two.bin', storageKey: 'two' }
    const three = { id: 'three', name: 'three.bin', storageKey: 'three' }
    const small = { id: 'small', name: 'small.txt', storageKey: 'small' }

    const seeded = await collectWorkspaceInputs({}, window([one]), blobs, async () => '', [two, three, small])
    expect(Object.keys(seeded)).toEqual([workspaceInputPath(one), workspaceLibraryPath(two)])

    const files = Object.fromEntries(
      Array.from({ length: MAX_WORKSPACE_FILES }, (_, index) => [`notes/${index}.txt`, { base64: 'YQ==' }])
    )
    await expect(collectWorkspaceInputs(files, [], blobs, async () => '', [small])).resolves.toEqual({})
    await expect(
      collectWorkspaceInputs({}, window([one, two, three]), blobs, async () => '', [small])
    ).rejects.toBeInstanceOf(WorkspaceAttachmentCapacityError)
  })

  it('skips a library file above the single-file limit', async () => {
    const blobs = new InMemoryBlobStorage()
    await blobs.set('large', `data:application/octet-stream;base64,${base64(MAX_WORKSPACE_FILE_BYTES + 3)}`)
    await blobs.set('small', 'data:text/plain;base64,YQ==')
    const small = { id: 'small', name: 'small.txt', storageKey: 'small' }
    const seeded = await collectWorkspaceInputs({}, [], blobs, async () => '', [
      { id: 'large', name: 'large.bin', storageKey: 'large' },
      small,
    ])
    expect(Object.keys(seeded)).toEqual([workspaceLibraryPath(small)])
  })
})

describe('library seeds across generations', () => {
  const MB = 1024 * 1024
  const data = (bytes: number) => `data:application/octet-stream;base64,${Buffer.alloc(bytes).toString('base64')}`
  const window = (files: AttachmentMessage['files']): AttachmentMessage[] => [{ files, contentParts: [] }]
  const apply = (
    existing: Record<string, { base64: string }>,
    plan: Awaited<ReturnType<typeof planWorkspaceInputs>>
  ) => {
    const next = { ...existing }
    for (const path of plan.removed) delete next[path]
    return { ...next, ...plan.files }
  }
  async function libraryFixture() {
    const blobs = new InMemoryBlobStorage()
    for (const key of ['lib1', 'lib2', 'lib3']) await blobs.set(key, data(6 * MB))
    await blobs.set('fresh', data(3 * MB))
    const library = ['lib1', 'lib2', 'lib3'].map((key) => ({ id: key, name: `${key}.bin`, storageKey: key }))
    const fresh = { id: 'fresh', name: 'new.pdf', storageKey: 'fresh' }
    return { blobs, library, fresh }
  }

  it('lets a later upload take the room that library seeds of an earlier generation hold', async () => {
    const { blobs, library, fresh } = await libraryFixture()
    const first = await planWorkspaceInputs({}, [], blobs, async () => '', library)
    expect(Object.keys(first.files)).toEqual(library.map((file) => workspaceLibraryPath(file)))
    const seeded = apply({}, first)

    // Send-time preflight sees only the new upload.
    await expect(collectWorkspaceInputs(seeded, window([fresh]), blobs, async () => '')).resolves.toHaveProperty(
      workspaceInputPath(fresh) as string
    )

    // The next generation seeds the upload and keeps the library files that still fit.
    const second = await planWorkspaceInputs(seeded, window([fresh]), blobs, async () => '', library)
    expect(second.removed).toEqual([workspaceLibraryPath(library[0])])
    expect(Object.keys(second.files)).toEqual([workspaceInputPath(fresh)])
    expect(second.unplaced).toEqual([library[0]])
    expect(Object.keys(apply(seeded, second)).sort()).toEqual(
      [workspaceInputPath(fresh), workspaceLibraryPath(library[1]), workspaceLibraryPath(library[2])].sort()
    )
  })

  it('lets a window upload replace library seeds from other branches when it alone fills the workspace', async () => {
    const { blobs, library } = await libraryFixture()
    await blobs.set('big1', data(9 * MB))
    await blobs.set('big2', data(9 * MB))
    const big = ['big1', 'big2'].map((key) => ({ id: key, name: `${key}.bin`, storageKey: key }))
    const seeded = apply({}, await planWorkspaceInputs({}, [], blobs, async () => '', library))

    const plan = await planWorkspaceInputs(seeded, window(big), blobs, async () => '', library)

    expect(plan.removed.sort()).toEqual(library.map((file) => workspaceLibraryPath(file)).sort())
    expect(Object.keys(plan.files)).toEqual(big.map((file) => workspaceInputPath(file)))
    expect(plan.unplaced).toEqual(library)
  })

  it('still rejects window attachments that exceed the capacity on their own', async () => {
    const { blobs, library } = await libraryFixture()
    for (const key of ['w1', 'w2', 'w3']) await blobs.set(key, data(8 * MB))
    const files = ['w1', 'w2', 'w3'].map((key) => ({ id: key, name: `${key}.bin`, storageKey: key }))
    const seeded = apply({}, await planWorkspaceInputs({}, [], blobs, async () => '', library))
    await expect(planWorkspaceInputs(seeded, window(files), blobs, async () => '', library)).rejects.toBeInstanceOf(
      WorkspaceAttachmentCapacityError
    )
    await expect(collectWorkspaceInputs(seeded, window(files), blobs, async () => '')).rejects.toBeInstanceOf(
      WorkspaceAttachmentCapacityError
    )
    const uploads = Object.fromEntries(
      Array.from({ length: MAX_WORKSPACE_FILES }, (_, index) => [`input/upload-${index}.txt`, { base64: 'YQ==' }])
    )
    await expect(
      collectWorkspaceInputs(
        uploads,
        window([{ id: 'one', name: 'one.txt', storageKey: 'lib1' }]),
        blobs,
        async () => ''
      )
    ).rejects.toBeInstanceOf(WorkspaceAttachmentCapacityError)
  })

  it('never reclaims files the user or the model put outside input/library/', async () => {
    const { blobs, fresh } = await libraryFixture()
    const existing = {
      'input/photo-1-a.jpg': { base64: Buffer.alloc(9 * MB).toString('base64') },
      'output/report.bin': { base64: Buffer.alloc(9 * MB).toString('base64') },
    }
    await expect(planWorkspaceInputs(existing, window([fresh]), blobs, async () => '')).rejects.toBeInstanceOf(
      WorkspaceAttachmentCapacityError
    )
  })

  it('moves a library seed to the window path once the file is attached in the window', async () => {
    const { blobs, library } = await libraryFixture()
    const seeded = apply({}, await planWorkspaceInputs({}, [], blobs, async () => '', library))

    const plan = await planWorkspaceInputs(seeded, window([library[1]]), blobs, async () => '', library)

    expect(plan.removed).toEqual([workspaceLibraryPath(library[1])])
    expect(Object.keys(plan.files)).toEqual([workspaceInputPath(library[1])])
    expect(plan.unplaced).toEqual([])
    const after = apply(seeded, plan)
    expect(Object.keys(after).filter((path) => path.endsWith('lib2.bin'))).toEqual([workspaceInputPath(library[1])])

    // A library file already present at its window path is not copied again.
    const again = await planWorkspaceInputs(after, [], blobs, async () => '', library)
    expect(again).toEqual({ files: {}, removed: [], unplaced: [] })
  })

  it('places library files from other branches after the window without blocking it', async () => {
    const { blobs, library, fresh } = await libraryFixture()
    await blobs.set('other', data(15 * MB))
    const other = { id: 'other', name: 'other-branch.bin', storageKey: 'other' }

    const plan = await planWorkspaceInputs({}, window([fresh]), blobs, async () => '', [other, ...library])

    expect(Object.keys(plan.files)).toEqual([
      workspaceInputPath(fresh),
      workspaceLibraryPath(library[0]),
      workspaceLibraryPath(library[1]),
    ])
    expect(plan.unplaced).toEqual([other, library[2]])
  })

  it('skips library files whose stored content is missing without reporting them as placed', async () => {
    const { blobs, fresh } = await libraryFixture()
    const gone = { id: 'gone', name: 'gone.txt', storageKey: 'gone' }
    const plan = await planWorkspaceInputs({}, window([fresh]), blobs, async () => '', [gone])
    expect(Object.keys(plan.files)).toEqual([workspaceInputPath(fresh)])
    expect(plan.unplaced).toEqual([])
    expect((workspaceLibraryPath(gone) as string) in plan.files).toBe(false)
  })

  it('does not read library content once the workspace has no file slots left', async () => {
    const { library } = await libraryFixture()
    const blobs = new InMemoryBlobStorage()
    const get = vi.spyOn(blobs, 'get')
    const full = Object.fromEntries(
      Array.from({ length: MAX_WORKSPACE_FILES }, (_, index) => [`notes/${index}.txt`, { base64: 'YQ==' }])
    )
    const plan = await planWorkspaceInputs(full, [], blobs, async () => '', library)
    expect(get).not.toHaveBeenCalled()
    expect(plan.unplaced).toEqual(library)
  })

  it('describes unplaced library files as absent from the workspace', () => {
    expect(describeUnplacedLibraryFiles([])).toBe('')
    const note = describeUnplacedLibraryFiles([
      { id: 'a', name: 'contract.pdf', storageKey: 'a' },
      { id: 'b', name: 'budget.xlsx', storageKey: 'b' },
    ])
    expect(note).toContain('2 session files')
    expect(note).toContain('contract.pdf, budget.xlsx')
    expect(note).toContain('not in the workspace')
    expect(note).not.toContain('input/')
    const many = describeUnplacedLibraryFiles(
      Array.from({ length: 25 }, (_, index) => ({ id: `${index}`, name: `f${index}.txt`, storageKey: `${index}` }))
    )
    expect(many).toContain('25 session files')
    expect(many).toContain('and 5 more')
  })
})
