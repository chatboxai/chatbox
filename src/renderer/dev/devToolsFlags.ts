import { NODE_ENV } from '@/variables'

const SHOW_GUIDE_DEV_BUTTONS_KEY = 'dev-tools:show-guide-dev-buttons'
const FORCE_SHOW_NEW_USER_SCENARIO_CARDS_KEY = 'dev-tools:force-show-new-user-scenario-cards'
const SHOW_KB_SEARCH_PLAYGROUND_KEY = 'dev-tools:show-kb-search-playground'

export function getShowGuideDevButtonsFlag() {
  if (typeof window === 'undefined') return false
  return window.localStorage.getItem(SHOW_GUIDE_DEV_BUTTONS_KEY) === 'true'
}

export function setShowGuideDevButtonsFlag(show: boolean) {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(SHOW_GUIDE_DEV_BUTTONS_KEY, show ? 'true' : 'false')
}

export function getForceShowNewUserScenarioCardsFlag() {
  if (typeof window === 'undefined') return false
  return window.localStorage.getItem(FORCE_SHOW_NEW_USER_SCENARIO_CARDS_KEY) === 'true'
}

export function setForceShowNewUserScenarioCardsFlag(show: boolean) {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(FORCE_SHOW_NEW_USER_SCENARIO_CARDS_KEY, show ? 'true' : 'false')
}

export function getShowKbSearchPlaygroundFlag(): boolean {
  if (NODE_ENV === 'production' || typeof window === 'undefined') return false
  return window.localStorage.getItem(SHOW_KB_SEARCH_PLAYGROUND_KEY) === 'true'
}

export function setShowKbSearchPlaygroundFlag(show: boolean) {
  if (NODE_ENV === 'production' || typeof window === 'undefined') return
  window.localStorage.setItem(SHOW_KB_SEARCH_PLAYGROUND_KEY, show ? 'true' : 'false')
}
