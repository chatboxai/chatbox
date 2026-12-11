import {
  type I18nLanguage,
  languageNameMap as sharedLanguageNameMap,
  languages as sharedLanguages,
} from '@chatbox/i18n'
import type { Language } from '../../shared/types'

export const languageNameMap: Record<Language, string> = sharedLanguageNameMap

type SameMembers<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
/** Fails to compile when the translated languages and the settings schema's languages differ. */
type _TranslatedLanguagesMatchSettings = Assert<SameMembers<I18nLanguage, Language>>
type Assert<T extends true> = T

export const languages: Language[] = [...sharedLanguages]
