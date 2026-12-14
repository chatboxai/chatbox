import { appendFile } from 'node:fs/promises'
import path from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import type { Embedder } from './embedder'
import { loadEmbedder } from './embedder'
import { downloadOnDeviceEmbeddingModel } from './model'

/**
 * Downloads the real model into this folder (kept between runs) and runs it. Set CHATBOX_ON_DEVICE_EMBEDDING_BENCH
 * to a file path to also time 1000 knowledge base sized chunks per language and append the results there.
 */
const cacheDir = process.env.CHATBOX_ON_DEVICE_EMBEDDING_CACHE
const benchOutput = process.env.CHATBOX_ON_DEVICE_EMBEDDING_BENCH

const cosine = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0)

// Knowledge base chunks are at most 1200 characters.
const CHUNKS = {
  en: 'Chatbox splits each document into chunks of at most 1200 characters and stores one vector for every chunk. When you ask a question, the question is embedded with the same model and the closest chunks are added to the conversation. '.repeat(
    6
  ),
  zh: '知识库会把每个文档切成不超过一千二百个字符的片段，并为每个片段保存一个向量。提问时，问题会用同一个模型转换成向量，最接近的片段会被加入对话。'.repeat(
    18
  ),
}

describe.skipIf(!cacheDir)('on-device embedding with the real model', () => {
  let embedder: Embedder

  beforeAll(async () => {
    const dirs = { modelDir: path.join(cacheDir ?? '', 'model'), runtimeDir: path.join(cacheDir ?? '', 'runtime') }
    await downloadOnDeviceEmbeddingModel(fetch, dirs, () => {})
    embedder = await loadEmbedder(dirs.modelDir, dirs.runtimeDir)
  }, 30 * 60_000)

  it('returns unit vectors that rank related text above unrelated text, across languages', async () => {
    const embed = async (text: string, inputType: 'query' | 'passage') => (await embedder.embed(text, inputType)).vector
    const query = await embed('如何更换汽车轮胎', 'query')
    const related = await embed('更换轮胎时，先拧松螺母，再用千斤顶把车顶起来。', 'passage')
    const relatedEnglish = await embed('To change a flat tire, loosen the lug nuts and jack up the car.', 'passage')
    const unrelated = await embed('The stock market closed higher today after the earnings reports.', 'passage')

    expect(query).toHaveLength(384)
    expect(Math.hypot(...query)).toBeCloseTo(1, 5)
    expect(cosine(query, related)).toBeGreaterThan(cosine(query, unrelated) + 0.1)
    expect(cosine(query, relatedEnglish)).toBeGreaterThan(cosine(query, unrelated) + 0.05)
  })

  it('gives a text the same vector every time', async () => {
    const first = await embedder.embed(CHUNKS.en, 'passage')
    const second = await embedder.embed(CHUNKS.en, 'passage')
    expect(second.vector).toEqual(first.vector)
  })

  it.skipIf(!benchOutput)(
    'embeds 1000 chunks per language',
    async () => {
      for (const [language, chunk] of Object.entries(CHUNKS)) {
        const started = performance.now()
        let tokens = 0
        for (let i = 0; i < 1000; i++) tokens += (await embedder.embed(`${i} ${chunk}`, 'passage')).tokens
        const seconds = (performance.now() - started) / 1000
        await appendFile(
          benchOutput ?? '',
          `${language}: 1000 chunks, ${Math.round(tokens / 1000)} tokens each, ${seconds.toFixed(1)} s, rss ${Math.round(process.memoryUsage().rss / 1e6)} MB\n`
        )
      }
    },
    30 * 60_000
  )
})
