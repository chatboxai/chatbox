import { parsePreparationPreviewDelay } from '@chatbox/react/query'
import {
  type DevLaunchEnvironment,
  type DevLaunchOptions,
  isCleanScreenshotMode,
  parseDevLaunchOptions,
  parseSearchParams,
} from '@shared/dev-launch'

let capturedLaunchOptions: DevLaunchOptions | undefined
let capturedSlowLibraryBackfillMs = 0

export function readRendererSearch(location: Pick<Location, 'hash' | 'search'>): string {
  const hashQueryIndex = location.hash.indexOf('?')
  if (hashQueryIndex >= 0) {
    return location.hash.slice(hashQueryIndex + 1)
  }
  return location.search
}

function readRendererDevLaunchEnvironment(): DevLaunchEnvironment {
  return {
    CHATBOX_SKIP_GUIDE: process.env.CHATBOX_SKIP_GUIDE,
    CHATBOX_START_PAGE: process.env.CHATBOX_START_PAGE,
    CHATBOX_SHOW_TIPS: process.env.CHATBOX_SHOW_TIPS,
  }
}

export function captureRendererDevLaunchOptions(
  location: Pick<Location, 'hash' | 'search'> = typeof window === 'undefined'
    ? { hash: '', search: '' }
    : window.location
): DevLaunchOptions {
  if (!capturedLaunchOptions) {
    const search = parseSearchParams(readRendererSearch(location))
    const searchOptions = parseDevLaunchOptions({ search })
    const environmentOptions = parseDevLaunchOptions({ env: readRendererDevLaunchEnvironment() })
    capturedLaunchOptions = {
      skipGuide: searchOptions.skipGuide || environmentOptions.skipGuide,
      startPage: searchOptions.startPage ?? environmentOptions.startPage,
      showTips: searchOptions.showTips || environmentOptions.showTips,
    }
    capturedSlowLibraryBackfillMs = parsePreparationPreviewDelay(search.get('slowLibraryBackfill'))
  }
  return capturedLaunchOptions
}

export function getRendererDevLaunchOptions(): DevLaunchOptions {
  return capturedLaunchOptions ?? captureRendererDevLaunchOptions()
}

/**
 * Whether this launch hides one-time tips and promotional prompts; see `isCleanScreenshotMode`.
 * Only development and test builds honor it, so a launch flag never hides prompts in a release build.
 */
export function isRendererCleanScreenshotMode(buildMode: string = import.meta.env.MODE): boolean {
  return buildMode !== 'production' && isCleanScreenshotMode(getRendererDevLaunchOptions())
}

/**
 * Development preview: `slowLibraryBackfill=<ms>` keeps a conversation's one-time open preparation
 * visible for that long. Release builds ignore it.
 */
export function getRendererSlowLibraryBackfillMs(buildMode: string = import.meta.env.MODE): number {
  if (buildMode === 'production') return 0
  getRendererDevLaunchOptions()
  return capturedSlowLibraryBackfillMs
}

export function resetRendererDevLaunchOptions() {
  capturedLaunchOptions = undefined
  capturedSlowLibraryBackfillMs = 0
}
