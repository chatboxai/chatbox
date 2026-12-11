import { parseHTML } from 'linkedom'
import { type HtmlNode, htmlNodeToText } from '../shared/html-to-text'

export function htmlToText(html: string): string {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`)
  return htmlNodeToText(document.body as unknown as HtmlNode)
}
