import { InMemoryBlobStorage } from '@chatbox/core/testing'
import { expect, it } from 'vitest'
import { collectCompactedAttachments, describeCompactedAttachments } from '../context/attachments'
import { type AttachmentMessage, collectWorkspaceInputs, workspaceInputPath } from './workspace-inputs'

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
