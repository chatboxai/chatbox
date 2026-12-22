/**
 * @vitest-environment jsdom
 */

import { expect, test } from 'vitest'
import { serializeStyledSvg } from './pic_utils'

test('inlines computed colors and paints the background under the content', () => {
  document.body.innerHTML =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 100 50"><text style="fill: red">x</text></svg>'
  const svg = document.querySelector('svg') as SVGSVGElement

  const doc = new DOMParser().parseFromString(serializeStyledSvg(svg, '#123456'), 'image/svg+xml')
  const [background, text] = Array.from(doc.documentElement.children)

  expect(background.tagName).toBe('rect')
  expect(['x', 'y', 'width', 'height', 'fill'].map((name) => background.getAttribute(name))).toEqual([
    '-4',
    '-4',
    '100',
    '50',
    '#123456',
  ])
  expect(text.getAttribute('style')).toContain('fill: red')
  expect(svg.children).toHaveLength(1)
})
