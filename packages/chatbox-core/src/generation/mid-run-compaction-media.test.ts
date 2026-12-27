import assert from 'node:assert/strict'
import { IMAGE_TOKEN_ESTIMATE } from '@shared/token-estimation/attachments'
import {
  buildViewImageToolResultContent,
  buildViewImageUserMessage,
  viewImageAttachmentNotice,
} from '@shared/tools/view-image'
import { boundToolResultImages } from '@shared/tools/view-image-replay'
import type { ModelMessage } from 'ai'
import { describe, it } from 'vitest'
import {
  estimateModelMessageTokens,
  findKeptContentPartStartIndex,
  findKeptModelMessageStartIndex,
} from './mid-run-compaction'

function toolImage(size: number): ModelMessage {
  return {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: 'image-1',
        toolName: 'view_image',
        output: buildViewImageToolResultContent({
          filePath: 'a.png',
          base64Data: 'a'.repeat(size),
          mediaType: 'image/png',
        }),
      },
    ],
  }
}

describe('mid-run protocol media estimates', () => {
  it.each([true, false])('retains all pending images through compaction (native=%s)', (native) => {
    function batch(prefix: string): ModelMessage[] {
      const images = Array.from({ length: 8 }, (_, index) => ({
        filePath: `${prefix}-${index}.png`,
        base64Data: 'aW1hZ2U=',
        mediaType: 'image/png',
      }))
      return [
        {
          role: 'assistant',
          content: images.map((image) => ({
            type: 'tool-call',
            toolCallId: image.filePath,
            toolName: 'view_image',
            input: { file_path: image.filePath },
          })),
        },
        {
          role: 'tool',
          content: images.map((image) => ({
            type: 'tool-result',
            toolCallId: image.filePath,
            toolName: 'view_image',
            output: native
              ? buildViewImageToolResultContent(image)
              : { type: 'text', value: viewImageAttachmentNotice(image.filePath) },
          })),
        },
        ...(native ? [] : [buildViewImageUserMessage(images)]),
      ]
    }
    const pending = batch('new')
    const bounded = boundToolResultImages([...batch('old'), ...pending], 5)
    const retained = bounded.slice(findKeptModelMessageStartIndex(bounded, 1))
    assert.deepEqual(retained, pending)
    assert.deepEqual(boundToolResultImages(retained, 5), pending)
  })

  it('retains the text and reasoning that precede the kept tool call', () => {
    assert.equal(
      findKeptContentPartStartIndex(
        [
          { type: 'tool-call', state: 'result', toolCallId: 'old', toolName: 'search', args: {}, result: 'old' },
          { type: 'text', text: 'next step' },
          { type: 'reasoning', text: 'signed reasoning' },
          { type: 'tool-call', state: 'result', toolCallId: 'keep', toolName: 'search', args: {}, result: 'new' },
        ],
        new Set(['keep'])
      ),
      1
    )
  })

  it('does not count base64 bytes inside a native tool result', () => {
    assert.equal(estimateModelMessageTokens(toolImage(100)), estimateModelMessageTokens(toolImage(1_000_000)))
    assert.ok(estimateModelMessageTokens(toolImage(1_000_000)) < IMAGE_TOKEN_ESTIMATE + 200)
  })

  it('counts top-level and native tool-result images at the pre-send image estimate', () => {
    const userImages: ModelMessage = {
      role: 'user',
      content: [
        { type: 'image', image: 'data:image/png;base64,AAAA', mediaType: 'image/png' },
        { type: 'file', data: 'AAAA', mediaType: 'image/jpeg' },
      ],
    }
    assert.ok(estimateModelMessageTokens(userImages) >= 2 * IMAGE_TOKEN_ESTIMATE)
    assert.ok(estimateModelMessageTokens(toolImage(100)) >= IMAGE_TOKEN_ESTIMATE)
  })

  it('keeps a small constant for media other than images', () => {
    const media: ModelMessage = {
      role: 'user',
      content: [
        { type: 'file', data: 'AAAA', mediaType: 'application/pdf' },
        { type: 'file', data: 'AAAA', mediaType: 'audio/wav' },
      ],
    }
    assert.ok(estimateModelMessageTokens(media) < 200)
  })

  it('treats native tool media and synthetic user media consistently', () => {
    const user = buildViewImageUserMessage([
      { filePath: 'a.png', base64Data: 'a'.repeat(1_000_000), mediaType: 'image/png' },
    ])
    assert.ok(Math.abs(estimateModelMessageTokens(toolImage(1_000_000)) - estimateModelMessageTokens(user)) < 100)
  })

  it('still counts text alongside media', () => {
    const withText = toolImage(1_000_000)
    const content = withText.content as Array<{ output: { value: unknown[] } }>
    content[0].output.value.push({ type: 'text', text: 'important result '.repeat(1000) })
    assert.ok(estimateModelMessageTokens(withText) - estimateModelMessageTokens(toolImage(1_000_000)) > 3000)
  })

  it('does not exempt image-shaped values inside JSON tool results', () => {
    const json: ModelMessage = {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'json',
          toolName: 'query',
          output: { type: 'json', value: { type: 'image-data', data: 'x'.repeat(100_000) } },
        },
      ],
    }
    assert.ok(estimateModelMessageTokens(json) > 25_000)
  })
})
