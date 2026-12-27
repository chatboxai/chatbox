import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { isChatExportCandidateFile, partitionChatExportFiles } from './chatExportAttachment'

describe('chatExportAttachment', () => {
  it('filters candidate files quickly without touching images or regular docs', () => {
    expect(isChatExportCandidateFile(new File(['x'], 'photo.png', { type: 'image/png' }))).toBe(false)
    expect(isChatExportCandidateFile(new File(['x'], 'notes.md', { type: 'text/markdown' }))).toBe(false)
    expect(isChatExportCandidateFile(new File(['x'], 'chat.txt', { type: 'text/plain' }))).toBe(false)
    expect(isChatExportCandidateFile(new File([''], 'empty.json', { type: 'application/json' }))).toBe(false)
    expect(isChatExportCandidateFile(new File(['x'], 'backup.zip', { type: 'application/zip' }))).toBe(true)
    expect(isChatExportCandidateFile(new File(['x'], 'session.jsonl', { type: '' }))).toBe(true)
    expect(isChatExportCandidateFile(new File(['x'], 'session.json', { type: 'application/json' }))).toBe(true)
    expect(isChatExportCandidateFile(new File(['x'], 'chat.html', { type: 'text/html' }))).toBe(true)
  })

  it('partitions mixed accepted and rejected files into normal attachments, rejections, and export batches', async () => {
    const v3Zip = new File(
      [
        Uint8Array.from(
          zipSync({
            'manifest.json': strToU8(
              JSON.stringify({
                format: 'chatbox-backup',
                formatVersion: 3,
                layout: 'rows',
                archiveId: 'a1',
                createdAt: '2026-01-01T00:00:00.000Z',
                producer: 'Chatbox',
                selection: { sessions: true, settings: true, copilots: false, credentials: false },
              })
            ),
          })
        ),
      ],
      'chatbox-backup.zip',
      { type: 'application/zip' }
    )
    const normalZip = new File([Uint8Array.from(zipSync({ 'readme.txt': strToU8('hi') }))], 'other.zip', {
      type: 'application/zip',
    })
    const sessionJsonl = new File(
      [
        `${JSON.stringify({
          type: 'session',
          session: { id: 's1', name: 'Story 1', type: 'chat', activeThreadId: 't1' },
        })}\n`,
      ],
      's1.jsonl'
    )
    const sessionJson = new File(
      [
        JSON.stringify({
          id: 's2',
          name: 'Story 2',
          messages: [{ id: 'm1', role: 'user', contentParts: [{ type: 'text', text: 'hi' }] }],
        }),
      ],
      'session.json',
      { type: 'application/json' }
    )
    const normalText = new File(['hello world'], 'notes.txt', { type: 'text/plain' })

    const result = await partitionChatExportFiles([
      { file: normalText, canAttachNormally: true },
      { file: v3Zip, canAttachNormally: false },
      { file: normalZip, canAttachNormally: false },
      { file: sessionJsonl, canAttachNormally: false },
      { file: sessionJson, canAttachNormally: true },
    ])

    expect(result.normalFiles).toEqual([normalText])
    expect(result.rejectedFiles).toEqual([normalZip])
    expect(result.batches.length).toBe(2)
    expect(result.batches[0]).toMatchObject({
      kind: 'chatbox-backup',
      item: { file: v3Zip, canAttachNormally: false },
    })
    expect(result.batches[1]).toMatchObject({
      kind: 'chatbox-session',
    })
    if (result.batches[1].kind === 'chatbox-session') {
      expect(result.batches[1].items.map((item) => item.file)).toEqual([sessionJsonl, sessionJson])
    }
  })
})
