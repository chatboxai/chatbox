import { describe, expect, it, vi } from 'vitest'
import { createEmbedder, type EmbeddingSession, type EmbeddingTokenizer } from './embedder'

const HIDDEN = 2

/** Each token's hidden state is [id, 1], so mean pooling gives [mean id, 1] before normalization. */
function fakeSession(inputNames = ['input_ids', 'attention_mask', 'token_type_ids']) {
  const run = vi.fn((feeds: Record<string, { data: BigInt64Array; dims: readonly number[] }>) => {
    const ids = feeds.input_ids.data
    const data = new Float32Array(ids.length * HIDDEN)
    ids.forEach((id, i) => {
      data[i * HIDDEN] = Number(id)
      data[i * HIDDEN + 1] = 1
    })
    return Promise.resolve({ last_hidden_state: { data, dims: [1, ids.length, HIDDEN] } })
  })
  const session: EmbeddingSession<{ data: BigInt64Array; dims: readonly number[] }> = {
    inputNames,
    outputNames: ['last_hidden_state'],
    run,
  }
  return { session, run }
}

/** One token per character, its id the character code, wrapped in <s> (0) and </s> (2). */
const tokenizer: EmbeddingTokenizer = {
  encode: (text) => ({ ids: [0, ...Array.from(text, (char) => char.charCodeAt(0)), 2] }),
}

const makeTensor = (data: BigInt64Array, dims: number[]) => ({ data, dims })

describe('createEmbedder', () => {
  it('prefixes queries and passages and returns normalized mean-pooled vectors', async () => {
    const { session, run } = fakeSession()
    const embedder = createEmbedder(session, tokenizer, makeTensor)
    const passage = await embedder.embed('a', 'passage')
    const query = await embedder.embed('a', 'query')

    const sent = run.mock.calls.map(([feeds]) =>
      String.fromCharCode(...Array.from(feeds.input_ids.data, Number).slice(1, -1))
    )
    expect(sent).toEqual(['passage: a', 'query: a'])
    expect(Math.hypot(...passage.vector)).toBeCloseTo(1)
    const ids = [0, ...Array.from('passage: a', (char) => char.charCodeAt(0)), 2]
    const mean = ids.reduce((sum, id) => sum + id, 0) / ids.length
    expect(passage.vector[0] / passage.vector[1]).toBeCloseTo(mean)
    expect(passage.tokens).toBe(ids.length)
    expect(query.vector).not.toEqual(passage.vector)
  })

  it('feeds every input the model declares', async () => {
    const { session, run } = fakeSession()
    await createEmbedder(session, tokenizer, makeTensor).embed('ab', 'passage')
    const feeds = run.mock.calls[0][0]
    expect(Object.keys(feeds).sort()).toEqual(['attention_mask', 'input_ids', 'token_type_ids'])
    expect(Array.from(feeds.attention_mask.data, Number).every((value) => value === 1)).toBe(true)
    expect(Array.from(feeds.token_type_ids.data, Number).every((value) => value === 0)).toBe(true)
    expect(feeds.input_ids.dims).toEqual([1, 'passage: ab'.length + 2])

    const { session: withoutTypes, run: runWithoutTypes } = fakeSession(['input_ids', 'attention_mask'])
    await createEmbedder(withoutTypes, tokenizer, makeTensor).embed('ab', 'passage')
    expect(Object.keys(runWithoutTypes.mock.calls[0][0]).sort()).toEqual(['attention_mask', 'input_ids'])
  })

  it('truncates to 512 tokens and keeps the closing token', async () => {
    const { session, run } = fakeSession()
    const result = await createEmbedder(session, tokenizer, makeTensor).embed('x'.repeat(1000), 'passage')
    const ids = Array.from(run.mock.calls[0][0].input_ids.data, Number)
    expect(ids).toHaveLength(512)
    expect(ids[0]).toBe(0)
    expect(ids.at(-1)).toBe(2)
    expect(result.tokens).toBe(512)
  })
})
