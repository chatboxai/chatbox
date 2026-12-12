import { contextBridge, ipcRenderer } from 'electron'
import {
  BUILT_IN_BROWSER_CHANNELS,
  type BuiltInBrowserFloatingChatAction,
  type BuiltInBrowserFloatingChatInteraction,
  type BuiltInBrowserFloatingChatPayload,
} from '../shared/built-in-browser'
import { resolveComposerEnterAction } from '../shared/composer-enter-action'

contextBridge.exposeInMainWorld('floatingChat', {
  sendAction: (action: BuiltInBrowserFloatingChatAction) =>
    ipcRenderer.invoke(BUILT_IN_BROWSER_CHANNELS.floatingChatAction, action),
  interact: (interaction: BuiltInBrowserFloatingChatInteraction) =>
    ipcRenderer.invoke(BUILT_IN_BROWSER_CHANNELS.floatingChatInteract, interaction),
  resize: (height: number) => ipcRenderer.invoke(BUILT_IN_BROWSER_CHANNELS.floatingChatResize, height),
  onState: (callback: (payload: BuiltInBrowserFloatingChatPayload, restoreDraft: boolean) => void) => {
    ipcRenderer.on(BUILT_IN_BROWSER_CHANNELS.floatingChatState, (_event, payload, restoreDraft) =>
      callback(payload, restoreDraft)
    )
  },
  resolveEnterAction: resolveComposerEnterAction,
})
