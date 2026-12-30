import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { registerScheduledTasks } from './scheduled-tasks'

const electron = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: new EventEmitter(),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter(),
    ipcMain: { handle: vi.fn() },
  }
})
vi.mock('electron', () => electron)
vi.mock('electron-store', () => ({ default: class {} }))

it('allows the native updater to close the window before app before-quit', () => {
  const sender = { setBackgroundThrottling: vi.fn() }
  const scheduler = registerScheduledTasks(
    () => ({ webContents: sender }) as unknown as BrowserWindow,
    () => false
  )
  const arm = electron.ipcMain.handle.mock.calls.find(([name]) => name === 'schedule:arm')?.[1]
  arm({ sender }, true, null, false)
  expect(scheduler.shouldHide()).toBe(true)
  electron.autoUpdater.emit('before-quit-for-update')
  expect(scheduler.shouldHide()).toBe(false)
})
