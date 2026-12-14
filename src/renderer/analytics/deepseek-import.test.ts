import { beforeEach, expect, it, vi } from 'vitest'
import { trackDeepSeekImportClick, trackDeepSeekImportResult } from './deepseek-import'

const mocks = vi.hoisted(() => ({ click: vi.fn(), auto: vi.fn() }))
vi.mock('./jk', () => ({ trackJkClickEvent: mocks.click, trackJkAutoEvent: mocks.auto }))
beforeEach(() => vi.resetAllMocks())

it.each(['data_backup', 'deepseek_import', 'deepseek_import_zip'] as const)(
  'reports the %s entry without a source type',
  (content) => {
    trackDeepSeekImportClick({ content })
    expect(mocks.click).toHaveBeenCalledExactlyOnceWith('button_click', { pageName: 'setting_page', content })
  }
)
it.each(['zip', 'link'] as const)('reports start and cancel with type=%s', (type) => {
  trackDeepSeekImportClick({ content: 'deepseek_import_start', type })
  trackDeepSeekImportClick({ content: 'deepseek_import_cancel', type })
  expect(mocks.click.mock.calls).toEqual([
    ['button_click', { pageName: 'setting_page', content: 'deepseek_import_start', contentType: type }],
    ['button_click', { pageName: 'setting_page', content: 'deepseek_import_cancel', contentType: type }],
  ])
})
it.each(['zip', 'link'] as const)('reports successful %s imports without conversation data', (source) => {
  trackDeepSeekImportResult(source, { importedSessions: 1, cancelled: false })
  expect(mocks.auto).toHaveBeenCalledExactlyOnceWith('deepseek_chat_import_success', {
    pageName: 'setting_page',
    content: source,
  })
})
it.each([
  { importedSessions: 0, cancelled: false },
  { importedSessions: 2, cancelled: true },
  { importedSessions: 2, cancelled: false, error: 'Storage failure' },
])('does not claim success for %j', (result) => {
  trackDeepSeekImportResult('zip', result)
  expect(mocks.auto).not.toHaveBeenCalled()
})
it('keeps tracking failures out of the import flow', () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    mocks.click.mockImplementation(() => {
      throw new Error('SDK unavailable')
    })
    mocks.auto.mockImplementation(() => {
      throw new Error('SDK unavailable')
    })
    expect(() => trackDeepSeekImportClick({ content: 'deepseek_import' })).not.toThrow()
    expect(() => trackDeepSeekImportResult('zip', { importedSessions: 1, cancelled: false })).not.toThrow()
  } finally {
    warning.mockRestore()
  }
})
