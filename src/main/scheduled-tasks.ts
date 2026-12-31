import { app, autoUpdater, type BrowserWindow, ipcMain, Notification, powerMonitor } from 'electron'
import Store from 'electron-store'

export function registerScheduledTasks(getWindow: () => BrowserWindow | null, isCloseProtected: () => boolean) {
  let store: Store<{ data: unknown }> | undefined
  let active = false
  let quitting = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const tick = () => {
    const win = getWindow()
    if (active && win && !win.isDestroyed()) win.webContents.send('schedule:tick')
  }
  const arm = (enabled: boolean, delay: number | null) => {
    active = enabled
    clearTimeout(timer)
    if (active && delay !== null) timer = setTimeout(tick, Math.max(250, Math.min(60000, delay)))
  }
  const prepareToQuit = () => {
    quitting = !isCloseProtected()
  }
  app.on('before-quit', prepareToQuit)
  autoUpdater?.on('before-quit-for-update', prepareToQuit)
  app.on('will-quit', () => clearTimeout(timer))
  powerMonitor.on('resume', tick)
  ipcMain.handle('schedule:load', (event) => {
    if (event.sender !== getWindow()?.webContents) throw new Error('Invalid window')
    store ??= new Store({ name: 'scheduled-tasks' })
    return store.get('data') ?? { tasks: [], runs: [] }
  })
  ipcMain.handle('schedule:save', (event, data: unknown) => {
    if (!store || event.sender !== getWindow()?.webContents) throw new Error('Invalid window')
    store.set('data', data)
  })
  ipcMain.handle('schedule:arm', (event, enabled: boolean, delay: number | null, running: boolean) => {
    if (event.sender !== getWindow()?.webContents) return
    arm(enabled, delay)
    event.sender.setBackgroundThrottling(!running)
  })
  ipcMain.handle('schedule:notify', (event, title: string, body: string, sessionId?: string) => {
    if (event.sender !== getWindow()?.webContents || !Notification.isSupported()) return
    const notification = new Notification({ title, body })
    notification.on('click', () => {
      const win = getWindow()
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      win.webContents.send('navigate-to', sessionId ? `/session/${sessionId}` : '/scheduled-tasks')
    })
    notification.show()
  })
  return {
    shouldHide: () => active && !quitting,
    reset: () => arm(false, null),
  }
}
