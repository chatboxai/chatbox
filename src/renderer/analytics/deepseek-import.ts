import type { DeepSeekImportResult } from '@chatbox/core/importers/deepseek'
import { trackJkAutoEvent, trackJkClickEvent } from './jk'
import { JK_EVENTS, JK_PAGE_NAMES } from './jk-events'

export type DeepSeekImportSource = 'zip' | 'link'
type ImportButton =
  | { content: 'data_backup' | 'deepseek_import' | 'deepseek_import_zip' }
  | { content: 'deepseek_import_start' | 'deepseek_import_cancel'; type: DeepSeekImportSource }

export function trackDeepSeekImportClick(button: ImportButton): void {
  try {
    trackJkClickEvent(JK_EVENTS.BUTTON_CLICK, {
      pageName: JK_PAGE_NAMES.SETTING_PAGE,
      content: button.content,
      ...('type' in button ? { contentType: button.type } : {}),
    })
  } catch (error) {
    console.warn('Failed to track DeepSeek import click:', error)
  }
}

export function trackDeepSeekImportResult(
  source: DeepSeekImportSource,
  result: Pick<DeepSeekImportResult, 'cancelled' | 'error' | 'importedSessions'>
): void {
  if (result.cancelled || result.error || result.importedSessions === 0) return
  try {
    trackJkAutoEvent(JK_EVENTS.DEEPSEEK_CHAT_IMPORT_SUCCESS, {
      pageName: JK_PAGE_NAMES.SETTING_PAGE,
      content: source,
    })
  } catch (error) {
    console.warn('Failed to track DeepSeek import result:', error)
  }
}
