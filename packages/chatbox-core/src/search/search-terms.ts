const STOP_WORDS = new Set('a an and are as at be by for from in is it of on or that the this to with'.split(' '))

const CJK_STOP_CHARS = new Set(
  '的 了 着 过 吗 呢 吧 啊 呀 哦 嘛 之 在 是 和 与 或 也 都 就 而 并 很 太 更 最 这 那 其 我 你 他 她 它 把 被 给 向 从 对 以 为 于 中 上 下 里'.split(
    ' '
  )
)

const CJK_STOP_WORDS = new Set(
  '请问 一下 关于 什么 怎么 如何 为什么 哪些 哪个 这个 那个 这些 那些 可以 能够 应该 需要 或者 以及 因为 所以 但是 如果 就是 还是 进行 通过 相关 具体 我们 你们 他们 自己 一个 一种 的是 不是 没有 什么样 怎样 多少 是否'.split(
    ' '
  )
)

const CJK_RUN_RE = /^[぀-ヿ㐀-鿿가-힯]/
const COMPOUND_IDENT_RE = /[a-z0-9]+(?:[._/-][a-z0-9]+)+/gi
const VERSION_PREFIX_RE = /^v(\d+(?:\.\d+)+)$/i
const CPP_RE = /(?:^|[^\p{L}\p{N}])c\+\+(?=$|\d|[^\p{L}\p{N}])/giu
const CSHARP_RE = /(?:^|[^\p{L}\p{N}])c#(?=$|\d|[^\p{L}\p{N}])/giu
const FSHARP_RE = /(?:^|[^\p{L}\p{N}])f#(?=$|\d|[^\p{L}\p{N}])/giu

export const FTS_TOKENIZER_VERSION = '3'

const cjkSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
    : null

export function searchTerms(text: string): string[] {
  const terms: string[] = []
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
  for (const run of spaced.match(/[぀-ヿ㐀-鿿가-힯]+|(?:(?![぀-ヿ㐀-鿿가-힯])[\p{L}\p{M}\p{N}])+/gu) ?? []) {
    if (!CJK_RUN_RE.test(run)) {
      if (run.length < 2 || STOP_WORDS.has(run)) continue
      terms.push(run.length > 3 && run.endsWith('s') && !run.endsWith('ss') ? run.slice(0, -1) : run)
    } else if (run.length === 1) {
      terms.push(run)
    } else {
      for (let i = 0; i < run.length - 1; i++) terms.push(run.slice(i, i + 2))
    }
  }
  return terms
}

function pushCjkBigrams(run: string, out: string[]): void {
  if (run.length === 1) {
    if (!CJK_STOP_CHARS.has(run)) {
      out.push(run)
    }
    return
  }
  for (let i = 0; i < run.length - 1; i++) {
    out.push(run.slice(i, i + 2))
  }
}

function tokenizeCjkRun(run: string, out: string[]): void {
  if (!cjkSegmenter) {
    let chunk = ''
    for (const ch of run) {
      if (CJK_STOP_CHARS.has(ch)) {
        if (chunk) {
          pushCjkBigrams(chunk, out)
          chunk = ''
        }
      } else {
        chunk += ch
      }
    }
    if (chunk) {
      pushCjkBigrams(chunk, out)
    }
    return
  }

  let singleBuffer = ''
  let prevMultiWord = ''

  const flushSingleBuffer = (nextWord?: string) => {
    if (!singleBuffer) return
    if (singleBuffer.length >= 2) {
      pushCjkBigrams(singleBuffer, out)
    } else if (!CJK_STOP_CHARS.has(singleBuffer)) {
      let bridged = false
      if (nextWord && nextWord.length >= 2 && !CJK_STOP_WORDS.has(nextWord)) {
        out.push(`${singleBuffer}${nextWord[0]}`)
        bridged = true
      }
      if (prevMultiWord && prevMultiWord.length >= 2 && !CJK_STOP_WORDS.has(prevMultiWord)) {
        out.push(`${prevMultiWord[prevMultiWord.length - 1]}${singleBuffer}`)
        bridged = true
      }
      if (!bridged) {
        out.push(singleBuffer)
      }
    }
    singleBuffer = ''
  }

  for (const part of cjkSegmenter.segment(run)) {
    if (!part.isWordLike) continue
    const word = part.segment
    if (word.length === 1) {
      if (CJK_STOP_CHARS.has(word)) {
        flushSingleBuffer()
        prevMultiWord = ''
      } else {
        singleBuffer += word
      }
      continue
    }

    flushSingleBuffer(word)
    if (CJK_STOP_WORDS.has(word)) {
      prevMultiWord = ''
      continue
    }
    out.push(word)
    if (word.length >= 3) {
      for (let i = 0; i < word.length - 1; i++) {
        const bg = word.slice(i, i + 2)
        if (!CJK_STOP_WORDS.has(bg) && !(CJK_STOP_CHARS.has(bg[0]) && CJK_STOP_CHARS.has(bg[1]))) {
          out.push(bg)
        }
      }
    }
    prevMultiWord = word
  }

  flushSingleBuffer()
}

export function kbSearchTerms(text: string): string[] {
  if (!text) return []
  const terms: string[] = []

  if (CPP_RE.test(text)) {
    terms.push('cplusplus', 'cpp')
  }
  CPP_RE.lastIndex = 0
  if (CSHARP_RE.test(text)) {
    terms.push('csharp')
  }
  CSHARP_RE.lastIndex = 0
  if (FSHARP_RE.test(text)) {
    terms.push('fsharp')
  }
  FSHARP_RE.lastIndex = 0

  for (const match of text.matchAll(COMPOUND_IDENT_RE)) {
    const raw = match[0]
    const lower = raw.toLowerCase()
    terms.push(lower)
    const versionMatch = lower.match(VERSION_PREFIX_RE)
    if (versionMatch) {
      terms.push(versionMatch[1])
    }
  }

  for (const match of text.matchAll(/(?:^|[^a-z0-9])([a-z])([㐀-鿿])/gi)) {
    terms.push(`${match[1].toLowerCase()}${match[2]}`)
  }

  const spaced = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()

  for (const run of spaced.match(/[぀-ヿ㐀-鿿가-힯]+|(?:(?![぀-ヿ㐀-鿿가-힯])[\p{L}\p{M}\p{N}])+/gu) ?? []) {
    if (CJK_RUN_RE.test(run)) {
      tokenizeCjkRun(run, terms)
    } else {
      if (run.length < 2 || STOP_WORDS.has(run)) continue
      terms.push(run.length > 3 && run.endsWith('s') && !run.endsWith('ss') ? run.slice(0, -1) : run)
    }
  }

  return terms
}

export function formatFtsTokens(text: string): string {
  return kbSearchTerms(text).join(' ')
}

const MAX_FTS_QUERY_TERMS = 48

function selectBalancedTerms(uniqueTerms: string[], maxCount: number): string[] {
  if (uniqueTerms.length <= maxCount) {
    return uniqueTerms
  }
  const headCount = Math.ceil(maxCount / 2)
  const tailCount = maxCount - headCount
  return [...uniqueTerms.slice(0, headCount), ...uniqueTerms.slice(uniqueTerms.length - tailCount)]
}

export function buildFtsMatchQuery(query: string): string | null {
  let uniqueTerms = [...new Set(kbSearchTerms(query))]
  if (uniqueTerms.length === 0) {
    uniqueTerms = [...new Set(searchTerms(query))]
  }
  if (uniqueTerms.length === 0) {
    return null
  }
  const selected = selectBalancedTerms(uniqueTerms, MAX_FTS_QUERY_TERMS)
  return selected.map((term) => `"${term.replace(/"/g, '""')}"`).join(' OR ')
}
