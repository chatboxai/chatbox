import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  captureRendererDevLaunchOptions,
  getRendererDevLaunchOptions,
  getRendererSlowLibraryBackfillMs,
  isRendererCleanScreenshotMode,
  readRendererSearch,
  resetRendererDevLaunchOptions,
} from './dev-launch'

describe('readRendererSearch', () => {
  it('prefers query params embedded in the hash history', () => {
    expect(readRendererSearch({ hash: '#/settings?skipGuide=1', search: '?ignored=1' })).toBe('skipGuide=1')
  })

  it('falls back to the browser search string', () => {
    expect(readRendererSearch({ hash: '#/settings', search: '?skipGuide=1' })).toBe('?skipGuide=1')
  })
})

describe('captureRendererDevLaunchOptions', () => {
  beforeEach(() => {
    resetRendererDevLaunchOptions()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('reads skipGuide from a hash search', () => {
    expect(captureRendererDevLaunchOptions({ hash: '#/?skipGuide=1', search: '' })).toEqual({
      skipGuide: true,
      startPage: null,
      showTips: false,
    })
  })

  it('reads a start page from browser search', () => {
    expect(captureRendererDevLaunchOptions({ hash: '', search: '?startPage=/settings' })).toEqual({
      skipGuide: true,
      startPage: '/settings',
      showTips: false,
    })
  })

  it('reads launch defaults from the renderer build environment', () => {
    vi.stubEnv('CHATBOX_SKIP_GUIDE', '1')
    vi.stubEnv('CHATBOX_START_PAGE', '/settings')
    expect(captureRendererDevLaunchOptions({ hash: '', search: '' })).toEqual({
      skipGuide: true,
      startPage: '/settings',
      showTips: false,
    })
  })

  it('prefers the explicit URL launch target over the renderer build environment', () => {
    vi.stubEnv('CHATBOX_START_PAGE', '/about')
    expect(
      captureRendererDevLaunchOptions({
        hash: '#/settings?skipGuide=1&startPage=%2Fsettings',
        search: '',
      })
    ).toEqual({
      skipGuide: true,
      startPage: '/settings',
      showTips: false,
    })
  })

  it('keeps the first snapshot after later route rewrites drop the query', () => {
    captureRendererDevLaunchOptions({ hash: '', search: '?skipGuide=1' })
    captureRendererDevLaunchOptions({ hash: '', search: '' })
    expect(getRendererDevLaunchOptions()).toEqual({
      skipGuide: true,
      startPage: null,
      showTips: false,
    })
  })
})

describe('isRendererCleanScreenshotMode', () => {
  beforeEach(() => {
    resetRendererDevLaunchOptions()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    resetRendererDevLaunchOptions()
  })

  it('is on for a skip-guide launch', () => {
    captureRendererDevLaunchOptions({ hash: '#/?skipGuide=1', search: '' })
    expect(isRendererCleanScreenshotMode()).toBe(true)
  })

  it('is off for a normal launch', () => {
    captureRendererDevLaunchOptions({ hash: '#/', search: '' })
    expect(isRendererCleanScreenshotMode()).toBe(false)
  })

  it('is off when the launch keeps tips', () => {
    captureRendererDevLaunchOptions({ hash: '#/?skipGuide=1&showTips=1', search: '' })
    expect(isRendererCleanScreenshotMode()).toBe(false)
  })

  it('is off in a production build even with skipGuide', () => {
    captureRendererDevLaunchOptions({ hash: '#/?skipGuide=1', search: '' })
    expect(isRendererCleanScreenshotMode('production')).toBe(false)
    expect(isRendererCleanScreenshotMode('development')).toBe(true)
  })

  it('is off in a production build launched through the renderer build environment', () => {
    vi.stubEnv('CHATBOX_SKIP_GUIDE', '1')
    captureRendererDevLaunchOptions({ hash: '', search: '' })
    expect(isRendererCleanScreenshotMode('production')).toBe(false)
  })

  it('reads showTips from the renderer build environment', () => {
    vi.stubEnv('CHATBOX_SKIP_GUIDE', '1')
    vi.stubEnv('CHATBOX_SHOW_TIPS', '1')
    captureRendererDevLaunchOptions({ hash: '', search: '' })
    expect(isRendererCleanScreenshotMode()).toBe(false)
  })
})

describe('getRendererSlowLibraryBackfillMs', () => {
  beforeEach(() => {
    resetRendererDevLaunchOptions()
  })

  it('reads the preview delay from the launch query in development builds', () => {
    captureRendererDevLaunchOptions({ hash: '#/?skipGuide=1&slowLibraryBackfill=3000', search: '' })
    expect(getRendererSlowLibraryBackfillMs('development')).toBe(3000)
  })

  it('is ignored by release builds and without a valid value', () => {
    captureRendererDevLaunchOptions({ hash: '', search: '?slowLibraryBackfill=3000' })
    expect(getRendererSlowLibraryBackfillMs('production')).toBe(0)
    resetRendererDevLaunchOptions()
    captureRendererDevLaunchOptions({ hash: '', search: '?slowLibraryBackfill=soon' })
    expect(getRendererSlowLibraryBackfillMs('development')).toBe(0)
    resetRendererDevLaunchOptions()
    captureRendererDevLaunchOptions({ hash: '', search: '?slowLibraryBackfill=999999' })
    expect(getRendererSlowLibraryBackfillMs('development')).toBe(60000)
  })
})
