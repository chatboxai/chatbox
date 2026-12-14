import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import { htmlToText } from '../html-to-text'

/**
 * Extracts the readable body of a rendered page. Falls back to the page's visible text
 * when Readability cannot identify an article (search results, dashboards, feeds).
 */
export function extractReadableContent(params: { html: string; url: string; visibleText: string }): {
  title?: string
  content: string
  mode: 'article' | 'text'
} {
  const visibleText = params.visibleText.replace(/\n{3,}/g, '\n\n').trim()
  try {
    const { document } = parseHTML(params.html)
    const base = document.createElement('base')
    base.setAttribute('href', params.url)
    document.head?.prepend(base)
    const article = new Readability(document as unknown as Document, { charThreshold: 300 }).parse()
    const articleText = article?.content ? htmlToText(article.content) : ''
    // Readability occasionally keeps only a teaser; prefer visible text when it clearly holds more.
    if (articleText && articleText.length * 3 >= Math.min(visibleText.length, 20_000)) {
      return { title: article?.title || undefined, content: articleText, mode: 'article' }
    }
  } catch {
    // Malformed markup: visible text is still a faithful reading of the page.
  }
  return { content: visibleText, mode: 'text' }
}
