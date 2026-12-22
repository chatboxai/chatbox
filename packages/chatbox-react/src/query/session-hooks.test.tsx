// @vitest-environment jsdom
import type { SessionHeaderRead } from '@chatbox/core/ports'
import { InMemorySessionRepository } from '@chatbox/core/testing'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { describe, expect, it } from 'vitest'
import { QueryKeys } from './query-keys'
import { createSessionHooks } from './session-hooks'
import { createSessionQueryDefinitions, type SessionQuerySource } from './session-query-options'

describe('useSessionHeaderValue', () => {
  it('renders again only when the selected header value changes', async () => {
    const repository = new InMemorySessionRepository()
    await repository.seedSession({
      id: 's',
      name: 'Chat',
      type: 'chat',
      messages: [{ id: 'u', role: 'user', contentParts: [{ type: 'text', text: 'Question' }] }],
    })
    const header = await repository.getSessionHeader('s')
    if (!header) throw new Error('missing header')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const source = { getSessionHeader: async () => header } as unknown as SessionQuerySource
    const hooks = createSessionHooks(createSessionQueryDefinitions(source))
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    let renders = 0
    const selectName = (value: SessionHeaderRead['header'] | null) => value?.name ?? null
    const view = renderHook(
      () => {
        renders += 1
        return hooks.useSessionHeaderValue('s', selectName)
      },
      { wrapper }
    )
    await waitFor(() => expect(view.result.current).toBe('Chat'))
    const settled = renders

    await act(async () => {
      client.setQueryData<SessionHeaderRead>(QueryKeys.ChatSessionHeader('s'), {
        ...header,
        revision: header.revision + 1,
        header: { ...header.header },
      })
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(renders).toBe(settled)

    act(() => {
      client.setQueryData<SessionHeaderRead>(QueryKeys.ChatSessionHeader('s'), {
        ...header,
        revision: header.revision + 2,
        header: { ...header.header, name: 'Renamed' },
      })
    })
    await waitFor(() => expect(view.result.current).toBe('Renamed'))
    expect(renders).toBe(settled + 1)
  })
})
