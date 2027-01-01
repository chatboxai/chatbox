// Disable no-unused-vars, broken for spread args
/* eslint no-unused-vars: off */
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { ALLOWED_INVOKE_CHANNELS } from 'src/shared/electron-ipc-channels'
import type { ElectronIPC } from 'src/shared/electron-types'

// export type Channels = 'ipc-example';

/**
 * Forwards to ipcRenderer.invoke, but only for channels on the allowlist.
 *
 * This is a security boundary, not a convenience wrapper: `contextBridge`
 * exposes whatever this function does to *every* script that ever runs in
 * the renderer's main world — including a future XSS payload, a compromised
 * dependency, or malicious content rendered into the DOM (e.g. from a chat
 * message). Forwarding an arbitrary, renderer-supplied channel straight to
 * ipcRenderer.invoke would let any such script call any main-process IPC
 * handler — file read/write, the persisted settings store (API keys
 * included), MCP process spawning, and more — with attacker-controlled
 * arguments. Keep this check even though every legitimate call site already
 * uses a channel from ALLOWED_INVOKE_CHANNELS; the check is for code that
 * doesn't come from a legitimate call site.
 */
function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  if (!ALLOWED_INVOKE_CHANNELS.has(channel)) {
    return Promise.reject(new Error(`Blocked IPC invoke: "${channel}" is not on the renderer allowlist`))
  }
  return ipcRenderer.invoke(channel, ...args)
}

function createListener<T extends unknown[]>(channel: string) {
  return (callback: (...args: T) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, ...args: T) => callback(...args)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  }
}

function addMcpStdioTransportEventListener<Args extends unknown[]>(
  transportId: string,
  event: string,
  callback?: (...args: Args) => void
) {
  const channel = `mcp:stdio-transport:${transportId}:${event}`
  const listener = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => {
    callback?.(...(args as Args))
  }
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

// Deep links can arrive while the renderer is still bootstrapping. Hold the latest one until
// the app subscribes so a link that launched the app is not dropped.
let navigateCallback: ((path: string) => void) | undefined
let pendingNavigation: string | undefined
ipcRenderer.on('navigate-to', (_event, path: string) => {
  if (navigateCallback) {
    navigateCallback(path)
  } else {
    pendingNavigation = path
  }
})

const electronHandler: ElectronIPC = {
  invoke,
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  onSystemThemeChange: (callback: () => void) => {
    ipcRenderer.on('system-theme-updated', callback)
    return () => ipcRenderer.off('system-theme-updated', callback)
  },
  onWindowMaximizedChanged: (callback: (_: Electron.IpcRendererEvent, windowMaximized: boolean) => void) => {
    ipcRenderer.on('window:maximized-changed', callback)
    return () => ipcRenderer.off('window:maximized-changed', callback)
  },
  onWindowFocused: (callback: (_: Electron.IpcRendererEvent) => void) => {
    ipcRenderer.on('window:focused', callback)
    return () => ipcRenderer.off('window:focused', callback)
  },
  onScheduleTick: createListener('schedule:tick'),
  onTaskCloseRequest: createListener('task-operation:close-requested'),
  onWindowShow: (callback: () => void) => {
    ipcRenderer.on('window-show', callback)
    return () => ipcRenderer.off('window-show', callback)
  },
  addMcpStdioTransportEventListener,
  onNavigate: (callback: (path: string) => void) => {
    navigateCallback = callback
    if (pendingNavigation !== undefined) {
      const path = pendingNavigation
      pendingNavigation = undefined
      callback(path)
    }
    return () => {
      if (navigateCallback === callback) {
        navigateCallback = undefined
      }
    }
  },
  onSkillsBuiltinUpdated: createListener('skills:builtin-updated'),
  onBuiltInBrowserTabs: createListener('built-in-browser:tabs'),
  onBuiltInBrowserShortcut: createListener('built-in-browser:shortcut'),
  onBuiltInBrowserFloatingChatAction: createListener('built-in-browser:floating-chat-action'),
  onSpeechPrepareProgress: createListener('speech:prepare-progress'),
  onOnDeviceEmbeddingDownloadProgress: createListener('on-device-embedding:download-progress'),
  onTokenUsageRecorded: createListener('token-usage:recorded'),

  // Auto-updater events
  onUpdaterChecking: createListener('updater:checking'),
  onUpdaterAvailable: createListener('updater:available'),
  onUpdaterNotAvailable: createListener('updater:not-available'),
  onUpdaterProgress: createListener('updater:progress'),
  onUpdaterDownloaded: createListener('updater:downloaded'),
  onUpdaterError: createListener('updater:error'),
}

contextBridge.exposeInMainWorld('electronAPI', electronHandler)
