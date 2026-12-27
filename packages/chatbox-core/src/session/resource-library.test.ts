import { describe, expect, it } from 'vitest'
import { resourceLibraryView, type SessionResourceEntry, sessionFileResources } from './resource-library'

const report = { name: 'report.csv', storageKey: 'parsed-report', rawStorageKey: 'raw-report', id: 'report' }
const notes = { name: 'notes.txt', storageKey: 'parsed-notes', id: 'notes' }

function library(entries: Array<Omit<SessionResourceEntry, 'registeredAt'>>) {
  return resourceLibraryView(
    's',
    1,
    entries.map((entry, index) => ({ ...entry, registeredAt: index }))
  )
}

describe('sessionFileResources', () => {
  it('takes the library alone when the path holds no resources', () => {
    const view = library([
      { ...report, id: 'file:report', kind: 'file', fileId: report.id },
      { id: 'link:l', kind: 'link', storageKey: 'link-key', name: 'Link' },
    ])
    expect(sessionFileResources(view, { sandboxSeedAttachments: [], fileResourceKeys: [] })).toEqual({
      seeds: [report],
      keys: ['parsed-report', 'link-key'],
    })
  })

  it('takes the path alone without a library', () => {
    expect(
      sessionFileResources(undefined, { sandboxSeedAttachments: [notes], fileResourceKeys: ['parsed-notes'] })
    ).toEqual({ seeds: [notes], keys: ['parsed-notes'] })
    expect(sessionFileResources(undefined, undefined)).toEqual({ seeds: [], keys: [] })
  })

  it('puts the library first and keeps one seed per destination and one copy of each key', () => {
    const view = library([{ ...report, id: 'file:report', kind: 'file', fileId: report.id }])
    const pathCopy = { ...report }
    expect(
      sessionFileResources(view, {
        sandboxSeedAttachments: [notes, pathCopy],
        fileResourceKeys: ['parsed-notes', 'parsed-report'],
      })
    ).toEqual({ seeds: [report, notes], keys: ['parsed-report', 'parsed-notes'] })
  })
})
