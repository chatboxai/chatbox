import type { SessionSearchHit } from '@chatbox/core/application/session'
import { Dialog, DialogContent, useTheme } from '@mui/material'
import { AutomationAdjacentAttr, TestId } from '@shared/automation/testids'
import { Loader2, ScanSearch } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Mark from '@/components/common/Mark'
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import { cn } from '@/lib/utils'
import { useRouteSessionId } from '@/navigation'
import { switchCurrentSession } from '@/stores/session/crud'
import { prepareSessionSearchTarget } from '@/stores/session-search-target'
import { searchSessions } from '@/stores/sessionHelpers'
import { useSettingsStore } from '@/stores/settingsStore'
import { type SearchDialogScope, uiStore, useUIStore } from '@/stores/uiStore'

type SearchTarget = Exclude<SearchDialogScope, 'all'>

const SearchPreview = memo(function SearchPreview({ query, preview }: { query: string; preview: string }) {
  return (
    <div className="min-w-0 whitespace-pre-wrap break-words">
      <Mark marks={[query]}>{preview}</Mark>
    </div>
  )
})

export default function SearchDialog() {
  const scope = useUIStore((s) => s.searchDialogScope)
  const currentSessionId = useRouteSessionId()
  const setScope = useUIStore((s) => s.setSearchDialogScope)
  const unavailable = scope === 'current-session' && !currentSessionId
  useEffect(() => {
    if (unavailable) setScope(null)
  }, [unavailable, setScope])
  if (!scope || unavailable) return null
  return (
    <ConversationSearch
      key={`${scope}:${currentSessionId}`}
      scope={currentSessionId ? scope : 'global'}
      currentSessionId={currentSessionId}
    />
  )
}

function ConversationSearch({
  scope,
  currentSessionId,
}: {
  scope: SearchDialogScope
  currentSessionId: string | null
}) {
  const isSmallScreen = useIsSmallScreen()
  const setScope = useUIStore((s) => s.setSearchDialogScope)
  const [target, setTarget] = useState<SearchTarget | null>(null)
  const targets: SearchTarget[] = scope === 'all' ? ['current-session', 'global'] : [scope]
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [searchInput, setSearchInput] = useState('')
  const [searchResult, setSearchResult] = useState<SessionSearchHit[]>([])
  const request = useRef<AbortController | null>(null)
  const theme = useTheme()
  const { t } = useTranslation()
  const ref = useRef<HTMLInputElement>(null)
  const hideSystemPromptMessage = useSettingsStore((s) => s.hideSystemPromptMessage)
  const placeholder = {
    'current-session': t('Search in Current Conversation'),
    global: t('Search conversations'),
    all: t('Type a command or search'),
  }[scope]
  const roleLabels = { user: t('User'), assistant: t('Assistant'), system: t('System'), tool: t('Tool') }
  const groups = new Map<string, SessionSearchHit[]>()
  for (const hit of searchResult) {
    const group = groups.get(hit.sessionId) ?? []
    group.push(hit)
    groups.set(hit.sessionId, group)
  }

  const cancelSearch = () => {
    request.current?.abort()
    request.current = null
  }
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!ref.current?.value) ref.current?.focus()
    }, 200)
    return () => {
      clearTimeout(timer)
      request.current?.abort()
      request.current = null
    }
  }, [])

  const close = () => {
    cancelSearch()
    setScope(null)
  }
  const onSearchInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    cancelSearch()
    setLoading(false)
    setFailed(false)
    setTarget(null)
    setSearchInput(e.currentTarget.value)
  }
  const onSearchClick = async (flag: SearchTarget) => {
    const query = searchInput.trim()
    if (!query) {
      ref.current?.focus()
      return
    }
    if (flag === 'current-session' && !currentSessionId) return
    cancelSearch()
    const controller = new AbortController()
    request.current = controller
    const isCurrent = () => request.current === controller && !controller.signal.aborted
    setTarget(flag)
    setSearchResult([])
    setFailed(false)
    setLoading(true)
    if (isSmallScreen) ref.current?.blur()
    else ref.current?.select()
    try {
      const result = await searchSessions(query, {
        sessionId: flag === 'current-session' ? (currentSessionId ?? undefined) : undefined,
        includeSessionTitle: scope !== 'current-session',
        hideSystemPromptMessage,
        signal: controller.signal,
        onProgress: (progress) => {
          if (!isCurrent()) return
          setSearchResult(progress.hits)
          setFailed(progress.failedSessionIds.length > 0)
        },
      })
      if (isCurrent()) {
        setSearchResult(result.hits)
        setFailed(result.failedSessionIds.length > 0)
      }
    } catch {
      if (isCurrent()) setFailed(true)
    } finally {
      if (isCurrent()) {
        request.current = null
        setLoading(false)
      }
    }
  }
  const selectHit = (hit: SessionSearchHit) => {
    if (currentSessionId !== hit.sessionId) {
      if (hit.messageId) prepareSessionSearchTarget(hit.sessionId, hit.messageId)
      void switchCurrentSession(hit.sessionId)
    } else if (hit.messageId) {
      const navigation = uiStore.getState().transcriptNavigation
      if (navigation?.sessionId === hit.sessionId) void navigation.openSearch(hit.messageId)
    }
    close()
  }

  return (
    <Dialog open onClose={close} fullWidth maxWidth={target ? 'md' : 'sm'}>
      <DialogContent sx={{ padding: '0.5rem' }}>
        <Command shouldFilter={false} label={placeholder}>
          <CommandInput
            ref={ref}
            autoFocus={!isSmallScreen}
            value={searchInput}
            onInput={onSearchInput}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation()
            }}
            enterKeyHint="search"
            data-testid={TestId.session.searchInput}
            className={cn('border-none', 'shadow-none', theme.palette.mode === 'dark' ? 'text-white' : 'text-black')}
            placeholder={`${placeholder}...`}
          />
          {!target && (
            <CommandList>
              <CommandGroup heading={scope === 'all' ? t('Search') : undefined} value="search">
                {targets.map((flag) => (
                  <CommandItem
                    key={flag}
                    value={`search-${flag}`}
                    data-testid={flag === 'global' ? TestId.session.searchAll : TestId.session.searchCurrent}
                    className={cn(
                      'min-h-11 cursor-pointer',
                      theme.palette.mode === 'dark' ? 'aria-selected:bg-slate-500' : 'aria-selected:bg-slate-100'
                    )}
                    onSelect={() => void onSearchClick(flag)}
                  >
                    <ScanSearch className="mr-2 h-4 w-4" />
                    <span className="min-w-0 truncate">
                      {t(flag === 'global' ? 'Search All Conversations' : 'Search in Current Conversation')}
                      {searchInput.length > 0 ? ` "${searchInput}"` : ''}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          )}
          {target && (
            <>
              {loading && (
                <div role="status" aria-label={String(t('Search'))} className="flex justify-center items-center py-2">
                  <Loader2 className="animate-spin" />
                </div>
              )}
              {failed && (
                <div role="alert" className="px-2 py-1">
                  {t('Error')}
                </div>
              )}
              <CommandList>
                {!loading && failed && (
                  <CommandItem
                    value="retry"
                    className="min-h-11 cursor-pointer"
                    onSelect={() => void onSearchClick(target)}
                  >
                    {t('Retry')}
                  </CommandItem>
                )}
                {!loading && !failed && !searchResult.length && (
                  <div role="status" className="py-6 text-center text-sm">
                    {t('No results found')}
                  </div>
                )}
                {[...groups].map(([sessionId, hits], groupIndex) => (
                  <CommandGroup
                    key={sessionId}
                    value={sessionId}
                    heading={scope !== 'current-session' ? `${t('Chat')} "${hits[0].sessionName}":` : undefined}
                    className={cn('[&_[cmdk-group-heading]]:font-bold', '[&_[cmdk-group-heading]]:opacity-50')}
                  >
                    {hits.map((hit, hitIndex) => (
                      <CommandItem
                        key={JSON.stringify([hit.sessionId, hit.messageId])}
                        value={`result-${groupIndex}-${hitIndex}`}
                        data-testid={TestId.session.searchResult}
                        {...{ [AutomationAdjacentAttr.sessionId]: hit.sessionId }}
                        className={cn(
                          theme.palette.mode === 'dark'
                            ? 'bg-slate-600 aria-selected:bg-slate-500'
                            : 'bg-slate-50 aria-selected:bg-slate-200',
                          'my-1 cursor-pointer bg-opacity-50'
                        )}
                        onSelect={() => selectHit(hit)}
                      >
                        <span className="mr-2 shrink-0 self-start rounded bg-chatbox-background-gray-secondary px-1.5 text-xs font-medium leading-5 text-chatbox-tint-secondary">
                          {hit.role ? roleLabels[hit.role] : t('Title')}
                        </span>
                        <SearchPreview query={searchInput.trim()} preview={hit.preview} />
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ))}
              </CommandList>
            </>
          )}
        </Command>
      </DialogContent>
    </Dialog>
  )
}
