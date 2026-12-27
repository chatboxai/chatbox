import { CloseButton, TextInput } from '@mantine/core'
import { IconSearch } from '@tabler/icons-react'
import { createContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ICON_SIZE, ICON_STROKE_WIDTH } from '@/components/common/IconButton'
import { ScalableIcon } from '@/components/common/ScalableIcon'

/** True while small screens show the search header; the copilot tabs hide meanwhile. */
export const CopilotSearchModeContext = createContext(false)

export interface CopilotSearchFieldProps {
  onSearch: (term: string) => void
  /** The current search term, so the field keeps showing it on the results page. */
  defaultValue?: string
  /** Escape leaves search through this instead of clearing the field; the clear button still only clears. */
  onEscape?: () => void
  /** The clear button empties the field and keeps focus there instead of submitting an empty search. */
  clearOnly?: boolean
  autoFocus?: boolean
  fullWidth?: boolean
}

/** Copilot search: a fixed-width field in the wide page header, the whole header on small screens. */
export function CopilotSearchField({
  onSearch,
  defaultValue,
  onEscape,
  clearOnly,
  autoFocus,
  fullWidth,
}: CopilotSearchFieldProps) {
  const { t } = useTranslation()
  const [value, setValue] = useState(defaultValue ?? '')
  const inputRef = useRef<HTMLInputElement>(null)

  // Follow the term in the URL when it changes on the same page, such as back/forward between two searches.
  useEffect(() => {
    setValue(defaultValue ?? '')
  }, [defaultValue])

  const handleClear = () => {
    setValue('')
    if (clearOnly) inputRef.current?.focus()
    else onSearch('')
  }

  return (
    <TextInput
      ref={inputRef}
      aria-label={t('Search copilots...') ?? ''}
      placeholder={t('Search copilots...') ?? ''}
      value={value}
      autoFocus={autoFocus}
      onChange={(e) => setValue(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) onSearch(value.trim())
        if (e.key === 'Escape') {
          if (onEscape) onEscape()
          else handleClear()
        }
      }}
      size={fullWidth ? 'sm' : 'xs'}
      w={fullWidth ? '100%' : 220}
      leftSection={<ScalableIcon icon={IconSearch} size={ICON_SIZE.inline} strokeWidth={ICON_STROKE_WIDTH} />}
      rightSection={
        value ? (
          <CloseButton
            size="sm"
            aria-label={t('Clear')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleClear}
          />
        ) : null
      }
    />
  )
}

export default CopilotSearchField
