/**
 * Word Count
 *
 * Word count in respect of CJK characters.
 *
 * Copyright (c) 2015 - 2016 by Hsiaoming Yang.
 *
 * https://github.com/yuehu/word-count
 */
const pattern =
  /[a-zA-Z0-9_\u0392-\u03c9\u00c0-\u00ff\u0600-\u06ff\u0400-\u04ff]+|[\u3040-\u309f\u30a1-\u30fa\u30fc-\u30ff\u31f0-\u31ff]+|[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\uff66-\uff9f\uac00-\ud7af]/g

/**
 * 统计文本中的字数，支持中日韩字符
 * @param data 要统计的文本
 * @returns 字数
 */
export function countWord(data: string): number {
  try {
    data = typeof data === 'string' ? data : JSON.stringify(data)
    return data.match(pattern)?.length ?? 0
  } catch (e) {
    // 在共享层不使用 Sentry，简单返回 -1 表示错误
    return -1
  }
}
