import { describe, expect, test } from 'vitest'
import { buildFtsMatchQuery, formatFtsTokens, kbSearchTerms, searchTerms } from './search-terms'

describe('search-terms', () => {
  test('searchTerms preserves legacy bigram and camelCase splitting for MCP tools', () => {
    expect(searchTerms('住宿报销年假')).toEqual(['住宿', '宿报', '报销', '销年', '年假'])
    expect(searchTerms('ERR_4092 getUserToken')).toEqual(['err', '4092', 'get', 'user', 'token'])
    expect(searchTerms('住宿')).toEqual(['住宿'])
  })

  test('kbSearchTerms combines Intl.Segmenter words with sub-bigrams for long words and OOV names', () => {
    const tsinghua = kbSearchTerms('清华大学软件学院')
    expect(tsinghua).toContain('清华大学')
    expect(tsinghua).toContain('清华')
    expect(tsinghua).toContain('大学')
    expect(tsinghua).toContain('软件')
    expect(tsinghua).toContain('学院')

    const historical = kbSearchTerms('张居正 冰敬 炭敬 潜规则')
    expect(historical).toContain('张居')
    expect(historical).toContain('居正')
    expect(historical).toContain('冰敬')
    expect(historical).toContain('炭敬')
    expect(historical).toContain('潜规')
    expect(historical).toContain('规则')

    const travel = kbSearchTerms('出团 集合时间')
    expect(travel).toContain('出团')
    expect(travel).toContain('集合')
    expect(travel).toContain('时间')
  })

  test('kbSearchTerms preserves version numbers, compound error codes, C++, and letter+CJK tokens', () => {
    const versionTerms = kbSearchTerms('v1.1.1 升级说明')
    expect(versionTerms).toContain('v1.1.1')
    expect(versionTerms).toContain('1.1.1')
    expect(versionTerms).toContain('升级')

    const errTerms = kbSearchTerms('ERR_AUTH_401')
    expect(errTerms).toContain('err_auth_401')
    expect(errTerms.filter((term) => term === 'err')).toHaveLength(1)
    expect(errTerms.filter((term) => term === 'auth')).toHaveLength(1)
    expect(errTerms.filter((term) => term === '401')).toHaveLength(1)

    const cppTerms = kbSearchTerms('C++17 C#12 F#8 内存泄漏')
    expect(cppTerms).toContain('cplusplus')
    expect(cppTerms).toContain('cpp')
    expect(cppTerms).toContain('csharp')
    expect(cppTerms).toContain('fsharp')
    expect(cppTerms).toContain('内存')
    expect(cppTerms).toContain('泄漏')

    const mixedTerms = kbSearchTerms('A轮融资估值')
    expect(mixedTerms).toContain('a轮')
    expect(mixedTerms).toContain('融资')
    expect(mixedTerms).toContain('估值')

    const latinBeforeCjk = kbSearchTerms('Chatbox知识库 PDF文档 API接口')
    expect(latinBeforeCjk).not.toContain('x知')
    expect(latinBeforeCjk).not.toContain('f文')
    expect(latinBeforeCjk).not.toContain('i接')
    expect(latinBeforeCjk).toContain('chatbox')
    expect(latinBeforeCjk).toContain('pdf')
    expect(latinBeforeCjk).toContain('api')
  })

  test('buildFtsMatchQuery strips Chinese stop words and keeps tail keywords on long questions', () => {
    const longQuestion =
      '请问一下这篇文章里关于公司内部各种历史背景发展历程以及人员组织架构演变过程之后最终关于报销差旅费和护照原件的具体要求是什么呢'
    const query = buildFtsMatchQuery(longQuestion)
    expect(query).not.toBeNull()
    expect(query).not.toContain('"请问"')
    expect(query).not.toContain('"一下"')
    expect(query).not.toContain('"关于"')
    expect(query).not.toContain('"什么"')
    expect(query).toContain('"报销"')
    expect(query).toContain('"护照"')
    expect(query).toContain('"原件"')
    expect(buildFtsMatchQuery('the and of')).toBeNull()
    expect(formatFtsTokens('ChatboxPro 知识库')).toContain('chatbox')
    expect(formatFtsTokens('ChatboxPro 知识库')).toContain('知识')
  })
})
