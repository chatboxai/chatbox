import { describe, expect, it } from 'vitest'
import { htmlToText } from './html-to-text'

describe('htmlToText', () => {
  it('keeps headings, list items and paragraph breaks', () => {
    const text = htmlToText('<h2>Setup</h2><p>First  step.</p><ul><li>One</li><li>Two</li></ul><p>Done<br>now</p>')
    expect(text).toBe('## Setup\n\nFirst step.\n\n- One\n- Two\n\nDone\nnow')
  })

  it('reads a full document without styles, scripts or inline image data', () => {
    const text = htmlToText(
      '<!DOCTYPE html><html><head><title>Deck</title><style>body{margin:0}</style><script>track()</script></head>' +
        '<body><section><h1>Market</h1><img src="data:image/jpeg;base64,/9j/4AAQSkZJRg==">' +
        '<p style="background:url(data:image/png;base64,iVBORw0KGgo=)">52% of tokens</p></section></body></html>'
    )
    expect(text).toBe('Deck\n\n# Market\n\n52% of tokens')
  })
})
