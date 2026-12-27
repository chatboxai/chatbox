import { describe, expect, it } from 'vitest'
import { OverlayMap, OverlaySet } from './overlay-collections'

describe('OverlayMap', () => {
  it('reads like a copied map with the changes applied', () => {
    const base = new Map(Array.from({ length: 1000 }, (_, index) => [`k${index}`, index] as const))
    const first = OverlayMap.with(
      base,
      [
        ['k1', -1],
        ['new', 7],
      ],
      ['k2']
    )
    const second = OverlayMap.with(first, [['k2', 2]], ['new', 'k3'])
    const expected = new Map(base)
    expected.set('k1', -1)
    expected.delete('k3')
    expect(second.size).toBe(expected.size)
    expect(new Map(second)).toEqual(expected)
    expect(second.get('k3')).toBeUndefined()
    expect(second.has('k3')).toBe(false)
    expect(second.get('k1')).toBe(-1)
    expect(first.get('new')).toBe(7)
    expect(base.get('k1')).toBe(1)
    expect([...second.keys()].slice(0, 3)).toEqual(['k0', 'k1', 'k2'])
  })

  it('flattens once the changes outgrow the shared base', () => {
    let map: ReadonlyMap<number, number> = new Map([[0, 0]])
    for (let index = 1; index <= 600; index++) map = OverlayMap.with(map, [[index, index]])
    expect(map.size).toBe(601)
    expect([...map.values()]).toEqual(Array.from({ length: 601 }, (_, index) => index))
  })
})

describe('OverlaySet', () => {
  it('adds values without copying the base', () => {
    const base = new Set(['a', 'b'])
    const next = OverlaySet.with(OverlaySet.with(base, ['c']), ['a', 'd'])
    expect(next.size).toBe(4)
    expect([...next]).toEqual(['a', 'b', 'c', 'd'])
    expect(next.has('d')).toBe(true)
    expect(base.has('c')).toBe(false)
  })
})
