const REMOVED = Symbol('removed')
const MINIMUM_FLATTEN_DELTA = 256

function flattenThreshold(baseSize: number) {
  return Math.max(MINIMUM_FLATTEN_DELTA, baseSize >> 3)
}

export class OverlayMap<K, V> implements ReadonlyMap<K, V> {
  readonly size: number

  private constructor(
    private readonly base: ReadonlyMap<K, V>,
    private readonly delta: ReadonlyMap<K, V | typeof REMOVED>,
    size: number
  ) {
    this.size = size
  }

  static with<K, V>(
    source: ReadonlyMap<K, V>,
    upsert: Iterable<readonly [K, V]>,
    removed: Iterable<K> = []
  ): ReadonlyMap<K, V> {
    const base = source instanceof OverlayMap ? (source.base as ReadonlyMap<K, V>) : source
    const delta = new Map<K, V | typeof REMOVED>(source instanceof OverlayMap ? source.delta : [])
    for (const key of removed) delta.set(key, REMOVED)
    for (const [key, value] of upsert) delta.set(key, value)
    if (delta.size > flattenThreshold(base.size)) {
      const flat = new Map(base)
      for (const [key, value] of delta) {
        if (value === REMOVED) flat.delete(key)
        else flat.set(key, value)
      }
      return flat
    }
    let size = base.size
    for (const [key, value] of delta) {
      const inBase = base.has(key)
      if (value === REMOVED && inBase) size--
      else if (value !== REMOVED && !inBase) size++
    }
    return new OverlayMap(base, delta, size)
  }

  get(key: K): V | undefined {
    const value = this.delta.get(key)
    if (value === REMOVED) return undefined
    return value !== undefined || this.delta.has(key) ? (value as V) : this.base.get(key)
  }

  has(key: K): boolean {
    if (this.delta.has(key)) return this.delta.get(key) !== REMOVED
    return this.base.has(key)
  }

  *entries(): MapIterator<[K, V]> {
    for (const [key, value] of this.base) {
      if (!this.delta.has(key)) yield [key, value]
      else {
        const replaced = this.delta.get(key)
        if (replaced !== REMOVED) yield [key, replaced as V]
      }
    }
    for (const [key, value] of this.delta) if (value !== REMOVED && !this.base.has(key)) yield [key, value]
  }

  *keys(): MapIterator<K> {
    for (const [key] of this.entries()) yield key
  }

  *values(): MapIterator<V> {
    for (const [, value] of this.entries()) yield value
  }

  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.entries()
  }

  forEach(callback: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown): void {
    for (const [key, value] of this.entries()) callback.call(thisArg, value, key, this)
  }
}

export class OverlaySet<T> implements ReadonlySet<T> {
  readonly size: number

  private constructor(
    private readonly base: ReadonlySet<T>,
    private readonly added: ReadonlySet<T>
  ) {
    this.size = base.size + added.size
  }

  static with<T>(source: ReadonlySet<T>, additions: Iterable<T>): ReadonlySet<T> {
    const base = source instanceof OverlaySet ? (source.base as ReadonlySet<T>) : source
    const added = new Set<T>(source instanceof OverlaySet ? source.added : [])
    for (const value of additions) if (!base.has(value)) added.add(value)
    if (added.size > flattenThreshold(base.size)) return new Set([...base, ...added])
    return new OverlaySet(base, added)
  }

  has(value: T): boolean {
    return this.base.has(value) || this.added.has(value)
  }

  *values(): SetIterator<T> {
    yield* this.base
    yield* this.added
  }

  keys(): SetIterator<T> {
    return this.values()
  }

  *entries(): SetIterator<[T, T]> {
    for (const value of this.values()) yield [value, value]
  }

  [Symbol.iterator](): SetIterator<T> {
    return this.values()
  }

  forEach(callback: (value: T, key: T, set: ReadonlySet<T>) => void, thisArg?: unknown): void {
    for (const value of this.values()) callback.call(thisArg, value, value, this)
  }
}
