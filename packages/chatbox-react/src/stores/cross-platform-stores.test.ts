import { describe, expect, test } from 'vitest'
import type { PersistStorage, StorageValue } from 'zustand/middleware'
import {
  AUTH_INFO_PERSIST_KEY,
  type AuthInfoPersistedState,
  createAuthInfoStore,
  createLastUsedModelStore,
  LAST_USED_MODEL_PERSIST_KEY,
  type LastUsedModelState,
} from '.'

class MemoryPersistStorage<T> implements PersistStorage<T> {
  readonly values = new Map<string, StorageValue<T>>()

  getItem(name: string): Promise<StorageValue<T> | null> {
    return Promise.resolve(this.values.get(name) ?? null)
  }

  setItem(name: string, value: StorageValue<T>): Promise<void> {
    this.values.set(name, value)
    return Promise.resolve()
  }

  removeItem(name: string): Promise<void> {
    this.values.delete(name)
    return Promise.resolve()
  }
}

describe('cross-platform Zustand stores', () => {
  test('persists generation and editing choices independently and restores both on restart', async () => {
    const storage = new MemoryPersistStorage<LastUsedModelState>()
    const store = createLastUsedModelStore({ storage, skipHydration: true })
    store.getState().setPictureModel('generation-provider', 'generation-model')
    store.getState().setPictureEditingModel('editing-provider', 'editing-model')
    store.getState().setPictureModel('generation-provider', 'new-generation-model')
    await Promise.resolve()
    const restored = createLastUsedModelStore({ storage, skipHydration: true })
    await restored.persist.rehydrate()
    expect(restored.getState().picture).toEqual({ provider: 'generation-provider', modelId: 'new-generation-model' })
    expect(restored.getState().pictureEditing).toEqual({ provider: 'editing-provider', modelId: 'editing-model' })
  })

  test('retains old generation settings when no editing model has been saved', async () => {
    const storage = new MemoryPersistStorage<LastUsedModelState>()
    storage.values.set(LAST_USED_MODEL_PERSIST_KEY, {
      state: { picture: { provider: 'custom', modelId: 'image' } },
      version: 0,
    })
    const store = createLastUsedModelStore({ storage, skipHydration: true })
    await store.persist.rehydrate()
    expect(store.getState().picture).toEqual({ provider: 'custom', modelId: 'image' })
    expect(store.getState().pictureEditing).toBeUndefined()
  })
  test('auth store preserves the existing key, version, hydration, and actions', async () => {
    const storage = new MemoryPersistStorage<AuthInfoPersistedState>()
    storage.values.set(AUTH_INFO_PERSIST_KEY, {
      state: { accessToken: 'access', refreshToken: 'refresh' },
      version: 0,
    })
    const store = createAuthInfoStore({ storage, skipHydration: true })

    await store.persist.rehydrate()

    expect(store.getState().getTokens()).toEqual({ accessToken: 'access', refreshToken: 'refresh' })
    store.getState().clearTokens()
    expect(store.getState().getTokens()).toBeNull()
  })

  test('last-used-model store hydrates through an injected async storage', async () => {
    const storage = new MemoryPersistStorage<LastUsedModelState>()
    storage.values.set(LAST_USED_MODEL_PERSIST_KEY, {
      state: { chat: { provider: 'openai', modelId: 'gpt-5' } },
      version: 0,
    })
    const store = createLastUsedModelStore({ storage, skipHydration: true })

    await store.persist.rehydrate()

    expect(store.getState().chat).toEqual({ provider: 'openai', modelId: 'gpt-5' })
    store.getState().setTaskModel('openai', 'gpt-5-codex')
    expect(store.getState().task).toEqual({ provider: 'openai', modelId: 'gpt-5-codex' })

    const pendingClear = store.getState().chat
    store.getState().setChatModel('claude', 'claude-new')
    store.getState().clearChatModel(pendingClear)
    expect(store.getState().chat).toEqual({ provider: 'claude', modelId: 'claude-new' })
    store.getState().clearChatModel({ provider: 'claude', modelId: 'claude-new' })
    expect(store.getState().chat).toBeUndefined()
    await Promise.resolve()
    expect(storage.values.get(LAST_USED_MODEL_PERSIST_KEY)?.state.chat).toBeUndefined()
  })
})
