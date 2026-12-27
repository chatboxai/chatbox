import { describe, expect, it } from 'vitest'
import { mimeTypeForFileName } from './mime-types'

describe('mimeTypeForFileName', () => {
  it('maps known extensions case-insensitively, including in paths', () => {
    expect(mimeTypeForFileName('report.PDF')).toBe('application/pdf')
    expect(mimeTypeForFileName('/workspace/site/assets/app.mjs')).toBe('text/javascript')
    expect(mimeTypeForFileName('C:\\exports\\chart.png')).toBe('image/png')
  })

  it('returns undefined for unknown or missing extensions', () => {
    expect(mimeTypeForFileName('archive.unknown')).toBeUndefined()
    expect(mimeTypeForFileName('README')).toBeUndefined()
    expect(mimeTypeForFileName('/dir.with.dots/README')).toBeUndefined()
  })
})
