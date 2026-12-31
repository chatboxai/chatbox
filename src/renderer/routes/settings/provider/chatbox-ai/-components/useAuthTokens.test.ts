// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatboxAccountQueryKeys } from '@/packages/chatbox-account-queries'
import { authInfoStore } from '@/stores/authInfoStore'
import queryClient from '@/stores/queryClient'
import { settingsStore } from '@/stores/settingsStore'
import { useAuthTokens } from './useAuthTokens'

const mocks = vi.hoisted(() => ({
  deactivateLicense: vi.fn(),
  stopServer: vi.fn(),
}))

vi.mock('@/packages/remote', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/packages/remote')>()),
  deactivateLicense: mocks.deactivateLicense,
}))

vi.mock('@/packages/mcp/controller', () => ({
  mcpController: {
    stopServer: mocks.stopServer,
  },
}))

function createDeferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('useAuthTokens.clearAuthTokens', () => {
  beforeEach(() => {
    mocks.deactivateLicense.mockReset().mockResolvedValue(undefined)
    mocks.stopServer.mockReset().mockResolvedValue(undefined)
    authInfoStore.setState({ accessToken: null, refreshToken: null })
    settingsStore.setState({
      licenseKey: '',
      licenseActivationMethod: undefined,
      licenseInstances: {},
      hasExpiredLicense: false,
      vibedropPublishKey: undefined,
      vibedropSlugs: undefined,
      vibedropSessionPublications: undefined,
      mcp: {
        ...settingsStore.getState().mcp,
        enabledBuiltinServers: [],
      },
    })
    queryClient.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  function seedAccountA() {
    authInfoStore.setState({
      accessToken: 'token-a-access',
      refreshToken: 'token-a-refresh',
    })
    settingsStore.setState({
      licenseKey: 'license-a',
      licenseActivationMethod: 'login',
      licenseInstances: { 'license-a': 'instance-a' },
      hasExpiredLicense: true,
      vibedropPublishKey: { email: 'a@example.com', key: 'vd-key-a' },
      vibedropSlugs: { 'artifact-a': 'slug-a' },
      vibedropSessionPublications: {
        'session-a': [
          {
            slug: 'slug-a',
            url: 'https://vibedrop.app/a',
            visibility: 'unlisted',
            updatedAt: 1,
          },
        ],
      },
    })
    queryClient.setQueryData(chatboxAccountQueryKeys.userProfile(), { email: 'a@example.com' })
  }

  function loginAccountB() {
    authInfoStore.setState({
      accessToken: 'token-b-access',
      refreshToken: 'token-b-refresh',
    })
    settingsStore.setState({
      licenseKey: 'license-b',
      licenseActivationMethod: 'login',
      licenseInstances: { 'license-b': 'instance-b' },
      hasExpiredLicense: true,
      vibedropPublishKey: { email: 'b@example.com', key: 'vd-key-b' },
      vibedropSlugs: { 'artifact-b': 'slug-b' },
      vibedropSessionPublications: {
        'session-b': [
          {
            slug: 'slug-b',
            url: 'https://vibedrop.app/b',
            visibility: 'unlisted',
            updatedAt: 2,
          },
        ],
      },
    })
    queryClient.setQueryData(chatboxAccountQueryKeys.userProfile(), { email: 'b@example.com' })
  }

  it('preserves newly signed-in account B when account A remote deactivation succeeds late', async () => {
    seedAccountA()
    const deferred = createDeferred<void>()
    mocks.deactivateLicense.mockReturnValueOnce(deferred.promise)

    const { result } = renderHook(() => useAuthTokens())

    let logoutPromise!: Promise<void>
    act(() => {
      logoutPromise = result.current.clearAuthTokens()
    })

    await waitFor(() => expect(mocks.deactivateLicense).toHaveBeenCalledOnce())
    expect(authInfoStore.getState().accessToken).toBeNull()
    expect(settingsStore.getState().vibedropPublishKey).toBeUndefined()
    expect(queryClient.getQueryData(chatboxAccountQueryKeys.userProfile())).toBeUndefined()

    act(() => {
      loginAccountB()
    })

    deferred.resolve()
    await act(async () => {
      await logoutPromise
    })

    expect(authInfoStore.getState().accessToken).toBe('token-b-access')
    expect(authInfoStore.getState().refreshToken).toBe('token-b-refresh')
    expect(settingsStore.getState().licenseKey).toBe('license-b')
    expect(settingsStore.getState().hasExpiredLicense).toBe(true)
    expect(settingsStore.getState().vibedropPublishKey).toEqual({ email: 'b@example.com', key: 'vd-key-b' })
    expect(settingsStore.getState().vibedropSlugs).toEqual({ 'artifact-b': 'slug-b' })
    expect(settingsStore.getState().vibedropSessionPublications).toEqual({
      'session-b': [
        {
          slug: 'slug-b',
          url: 'https://vibedrop.app/b',
          visibility: 'unlisted',
          updatedAt: 2,
        },
      ],
    })
    expect(queryClient.getQueryData(chatboxAccountQueryKeys.userProfile())).toEqual({ email: 'b@example.com' })
  })

  it('preserves newly signed-in account B when account A remote deactivation fails late', async () => {
    seedAccountA()
    const deferred = createDeferred<void>()
    mocks.deactivateLicense.mockReturnValueOnce(deferred.promise)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { result } = renderHook(() => useAuthTokens())

    let logoutPromise!: Promise<void>
    act(() => {
      logoutPromise = result.current.clearAuthTokens()
    })

    await waitFor(() => expect(mocks.deactivateLicense).toHaveBeenCalledOnce())
    expect(authInfoStore.getState().accessToken).toBeNull()
    expect(settingsStore.getState().vibedropPublishKey).toBeUndefined()
    expect(queryClient.getQueryData(chatboxAccountQueryKeys.userProfile())).toBeUndefined()

    act(() => {
      loginAccountB()
    })

    deferred.reject(new Error('network timeout'))
    await act(async () => {
      await logoutPromise
    })

    expect(errorSpy).toHaveBeenCalled()
    expect(authInfoStore.getState().accessToken).toBe('token-b-access')
    expect(authInfoStore.getState().refreshToken).toBe('token-b-refresh')
    expect(settingsStore.getState().licenseKey).toBe('license-b')
    expect(settingsStore.getState().hasExpiredLicense).toBe(true)
    expect(settingsStore.getState().vibedropPublishKey).toEqual({ email: 'b@example.com', key: 'vd-key-b' })
    expect(settingsStore.getState().vibedropSlugs).toEqual({ 'artifact-b': 'slug-b' })
    expect(settingsStore.getState().vibedropSessionPublications).toEqual({
      'session-b': [
        {
          slug: 'slug-b',
          url: 'https://vibedrop.app/b',
          visibility: 'unlisted',
          updatedAt: 2,
        },
      ],
    })
    expect(queryClient.getQueryData(chatboxAccountQueryKeys.userProfile())).toEqual({ email: 'b@example.com' })
  })

  it('clears all local account state even when remote license deactivation fails', async () => {
    seedAccountA()
    mocks.deactivateLicense.mockRejectedValueOnce(new Error('backend unavailable'))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { result } = renderHook(() => useAuthTokens())

    await act(async () => {
      await result.current.clearAuthTokens()
    })

    expect(errorSpy).toHaveBeenCalled()
    expect(authInfoStore.getState().accessToken).toBeNull()
    expect(authInfoStore.getState().refreshToken).toBeNull()
    expect(settingsStore.getState().licenseKey).toBeUndefined()
    expect(settingsStore.getState().hasExpiredLicense).toBe(false)
    expect(settingsStore.getState().vibedropPublishKey).toBeUndefined()
    expect(settingsStore.getState().vibedropSlugs).toBeUndefined()
    expect(settingsStore.getState().vibedropSessionPublications).toBeUndefined()
    expect(queryClient.getQueryData(chatboxAccountQueryKeys.userProfile())).toBeUndefined()
  })
})
