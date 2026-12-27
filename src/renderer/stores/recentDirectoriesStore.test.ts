import { beforeEach, describe, expect, test } from 'vitest'
import { recentDirectoriesStore } from './recentDirectoriesStore'

describe('recentDirectoriesStore', () => {
  beforeEach(() => {
    recentDirectoriesStore.setState({ directories: [] })
  })

  test('addDirectory puts the newest first, dedupes, and caps at five', () => {
    const { addDirectory } = recentDirectoriesStore.getState()
    for (const dir of ['/a', '/b', '/c', '/d', '/e', '/f']) {
      addDirectory(dir)
    }
    expect(recentDirectoriesStore.getState().directories).toEqual(['/f', '/e', '/d', '/c', '/b'])

    addDirectory('/d')
    expect(recentDirectoriesStore.getState().directories).toEqual(['/d', '/f', '/e', '/c', '/b'])
  })

  test('removeDirectory removes only the target entry', () => {
    recentDirectoriesStore.setState({ directories: ['/gone', '/kept'] })

    recentDirectoriesStore.getState().removeDirectory('/gone')

    expect(recentDirectoriesStore.getState().directories).toEqual(['/kept'])
  })

  test('removeDirectory is a no-op for an entry that is not present', () => {
    recentDirectoriesStore.setState({ directories: ['/kept'] })

    recentDirectoriesStore.getState().removeDirectory('/missing')

    expect(recentDirectoriesStore.getState().directories).toEqual(['/kept'])
  })
})
