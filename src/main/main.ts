// Polyfill browser canvas globals (DOMMatrix/Path2D/ImageData) that pdfjs-dist
// references at top level. Must run before any module that loads pdfjs, so keep
// this as the very first import. See pdfjs-globals.ts for details.
import './pdfjs-globals'

// Validate QA profile and task isolation before any Electron module can touch userData.
import { CHATBOX_QA_PREFLIGHT } from './qa-preflight'

// solve electron breaking changes, see https://www.electronjs.org/docs/latest/breaking-changes#behavior-changed-directory-databases-in-userdata-will-be-deleted
// since 1.21.0, and this NEEDS to be the first import that initializes Electron's app module.
import './legacy-database-migration'
import { registerFileTransferIpc } from './file-transfer-ipc'

/* eslint global-require: off, no-console: off, promise/always-return: off */

/**
 * This module executes inside of electron's main process. You can start
 * electron renderer process from here and communicate with the other processes
 * through IPC.
 *
 * When running `npm run build` or `npm run build:main`, this file is compiled to
 * `./src/main.js` using webpack. This gives us some performance wins.
 */

import fs from 'node:fs'
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeTheme,
  screen,
  session,
  shell,
  Tray,
} from 'electron'
import electronDebug from 'electron-debug'
import log from 'electron-log/main'
import os from 'os'
import path from 'path'
// @ts-expect-error - source-map-support doesn't have type definitions
import * as sourceMapSupport from 'source-map-support'
import type { ShortcutSetting } from 'src/shared/types'
import { applyDevLaunchHashToUrl, buildDevLaunchHash, parseDevLaunchOptions } from '../shared/dev-launch'
import type { FileEditRequest } from '../shared/file-edits'
import { KNOWN_LOCAL_PARSER_ERROR_CODES } from '../shared/file-parse-errors'
import { startChatboxAPIOriginProbing } from '../shared/request/chatboxai_pool'
import { VIEW_IMAGE_MAX_READ_BYTES } from '../shared/tools/view-image'
import { flushSentry, sentry } from './adapters/sentry'
import { registerAgentPersonaHandlers } from './agent-persona/ipc-handlers'
import * as analystic from './analystic-node'
import { AppUpdater } from './app-updater'
import * as autoLauncher from './autoLauncher'
import { formatTooLargeFileRead, readRegularFileBytesBounded } from './bounded-file-read'
import { registerBuiltInBrowserHandlers } from './built-in-browser'
import { handleDeepLink } from './deeplinks'
import { registerDesktopDirectRequestHandlers } from './desktop-direct-request'
import { editTextFile, writeTextFile } from './file-mutations'
import { parseFile } from './file-parser'
import { isQuitForInstallRequested } from './installer-command'
import { mainFetch } from './main-fetch'
import * as mcpIpc from './mcp/ipc-stdio-transport'
import MenuBuilder from './menu'
import { registerOAuthHandlers } from './oauth'
import * as proxy from './proxy'
import { getMainRuntimePolicy } from './qa-runtime'
import { getQaWindowPlacementMode, resolveQaWindowBounds } from './qa-window'
import { runRipgrepSearch } from './ripgrep-search'
import { cleanupSandboxResources, registerSandboxHandlers } from './sandbox'
import { bufferToArrayBuffer } from './sandbox/read-file-base64'
import { registerSkillsHandlers } from './skills'
import {
  delStoreBlob,
  getConfig,
  getSettings,
  getStoreBlob,
  getStoredLanguage,
  listStoreBlobKeys,
  setStoreBlob,
  store,
} from './store-node'
import { buildTrayMenuTemplate } from './tray-menu'
import * as windowState from './window_state'
import { loadWorkspaceInstructions } from './workspace-instructions'

const IS_HARMONY_BUILD = process.env.CHATBOX_BUILD_TARGET === 'harmony_app'
const IS_HARMONY_KB_ENABLED = process.env.CHATBOX_HARMONY_KB_ENABLED === 'true'
const MAIN_RUNTIME_POLICY = getMainRuntimePolicy(process.env, {
  isHarmonyBuild: IS_HARMONY_BUILD,
  isPackaged: app.isPackaged,
})
if (process.platform === 'darwin' && MAIN_RUNTIME_POLICY.isQa) {
  // Must run before ready. Accessory keeps a new Electron process from
  // becoming the frontmost app; showInactive() alone is not enough on macOS.
  app.setActivationPolicy('accessory')
}
const QA_RUNTIME_PATHS = CHATBOX_QA_PREFLIGHT.paths
const QA_LAUNCH_ARGUMENTS = CHATBOX_QA_PREFLIGHT.launchArguments
const DEV_LAUNCH_OPTIONS = parseDevLaunchOptions({
  argv: process.argv,
  env: process.env,
})
const DEV_LAUNCH_HASH = buildDevLaunchHash(DEV_LAUNCH_OPTIONS)

function exitHarmonyApp(): void {
  cleanupSandboxResources()
  app.exit(0)
}

if (QA_RUNTIME_PATHS && QA_LAUNCH_ARGUMENTS && MAIN_RUNTIME_POLICY.qaTaskId) {
  for (const directory of [
    QA_RUNTIME_PATHS.logsDir,
    QA_RUNTIME_PATHS.tempDir,
    QA_RUNTIME_PATHS.sandboxTmpRoot,
    QA_RUNTIME_PATHS.sandboxArtifactsRoot,
  ]) {
    fs.mkdirSync(directory, { recursive: true })
  }

  process.env.CHATBOX_QA_TASK_ROOT = QA_RUNTIME_PATHS.taskRoot
  process.env.TMPDIR = QA_RUNTIME_PATHS.tempDir
  process.env.TMP = QA_RUNTIME_PATHS.tempDir
  process.env.TEMP = QA_RUNTIME_PATHS.tempDir
  app.setPath('temp', QA_RUNTIME_PATHS.tempDir)
  app.setAppLogsPath(QA_RUNTIME_PATHS.logsDir)

  const qaLogPrefix = `[QA:${MAIN_RUNTIME_POLICY.qaTaskId}]`
  log.transports.console.format = `${qaLogPrefix} {h}:{i}:{s}.{ms} › {text}`
  log.transports.file.format = `${qaLogPrefix} [{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}`
  log.transports.file.resolvePathFn = () => QA_RUNTIME_PATHS.mainLogFile
  log.info('QA runtime initialized', {
    cdpPort: QA_LAUNCH_ARGUMENTS.cdpPort,
    taskRoot: QA_RUNTIME_PATHS.taskRoot,
    userDataDir: QA_LAUNCH_ARGUMENTS.userDataDir,
  })
}

function reportMainProcessError(
  error: unknown,
  context: {
    domain: string
    extras?: Record<string, unknown>
    handled: boolean
    operation: string
    priority: 'critical' | 'high' | 'normal'
  }
) {
  sentry.withScope((scope) => {
    scope.setTag('component', context.domain)
    scope.setTag('operation', context.operation)
    scope.setTag('error_domain', context.domain)
    scope.setTag('error_operation', context.operation)
    scope.setTag('error_handled', String(context.handled))
    scope.setTag('error_priority', context.priority)
    for (const [key, value] of Object.entries(context.extras ?? {})) {
      scope.setExtra(key, value)
    }
    sentry.captureException(error instanceof Error ? error : new Error(String(error)))
  })
}

let handlingFatalMainProcessError = false

process.on('uncaughtException', (error) => {
  if (handlingFatalMainProcessError) {
    process.exit(1)
  }
  handlingFatalMainProcessError = true
  reportMainProcessError(error, {
    domain: 'application',
    handled: false,
    operation: 'uncaught_exception',
    priority: 'critical',
  })
  void flushSentry(2000).finally(() => process.exit(1))
})

const knowledgeBaseInitPromise =
  IS_HARMONY_BUILD && !IS_HARMONY_KB_ENABLED
    ? Promise.resolve()
    : import('./knowledge-base/index.js')
        .then((mod) => mod.getInitPromise())
        .catch((error) => {
          log.error('[KB] Failed to initialize knowledge base during bootstrap:', error)
        })

const TRUTHY_ENV_VALUES = new Set(['1', 'true', 'yes', 'on'])

function initializeSessionAttachmentRagAfterAppReady() {
  if (IS_HARMONY_BUILD) {
    return Promise.resolve()
  }
  return import('./session-attachment-rag/index.js')
    .then((mod) => mod.getInitPromise())
    .catch((error) => {
      log.error('[SessionAttachmentRAG] Failed to initialize during bootstrap:', error)
    })
}

function isTruthyEnv(value: string | undefined): boolean {
  if (!value) {
    return false
  }
  return TRUTHY_ENV_VALUES.has(value.trim().toLowerCase())
}

function detectContainerEnvironment(): boolean {
  if (process.env.CONTAINER === 'docker' || !!process.env.KUBERNETES_SERVICE_HOST) {
    return true
  }
  if (fs.existsSync('/.dockerenv')) {
    return true
  }
  try {
    const cgroup = fs.readFileSync('/proc/1/cgroup', 'utf8')
    return /docker|containerd|kubepods|podman|lxc/i.test(cgroup)
  } catch {
    return false
  }
}

type LinuxRuntimeFlags = {
  disableGpu: boolean
  disableDevShmUsage: boolean
}

function getLinuxRuntimeFlags(): LinuxRuntimeFlags {
  const forceGpu = isTruthyEnv(process.env.CHATBOX_FORCE_GPU)
  const forceDisableGpu = isTruthyEnv(process.env.CHATBOX_DISABLE_GPU)
  const isCI = isTruthyEnv(process.env.CI)
  const isContainer = detectContainerEnvironment()
  const hasDisplayServer = !!process.env.DISPLAY || !!process.env.WAYLAND_DISPLAY

  return {
    disableGpu: forceGpu ? false : forceDisableGpu || isCI || isContainer || !hasDisplayServer,
    disableDevShmUsage: isCI || isContainer,
  }
}

// Linux startup compatibility flags:
// - Disable GPU only in constrained environments (CI/container/headless) or when explicitly requested.
// - Keep GPU enabled on normal Linux desktops for better rendering performance.
// - Use /tmp instead of /dev/shm only in CI/container environments.
// Must run before app.whenReady().
if (process.platform === 'linux' && !IS_HARMONY_BUILD) {
  const linuxRuntimeFlags = getLinuxRuntimeFlags()
  if (linuxRuntimeFlags.disableGpu) {
    app.disableHardwareAcceleration()
    app.commandLine.appendSwitch('disable-gpu')
  }
  if (linuxRuntimeFlags.disableDevShmUsage) {
    app.commandLine.appendSwitch('disable-dev-shm-usage')
  }
  const { disableGpu, disableDevShmUsage } = linuxRuntimeFlags
  log.info(`[Linux startup flags] disableGpu=${disableGpu}, disableDevShmUsage=${disableDevShmUsage}`)
}

// 这行代码是解决 Windows 通知的标题和图标不正确的问题，标题会错误显示成 electron.app.Chatbox
// 参考：https://stackoverflow.com/questions/65859634/notification-from-electron-shows-electron-app-electron
if (process.platform === 'win32') {
  app.setAppUserModelId(app.name)
}

const RESOURCES_PATH = app.isPackaged
  ? path.join(process.resourcesPath, 'assets')
  : path.join(__dirname, '../../assets')

const getAssetPath = (...paths: string[]): string => {
  return path.join(RESOURCES_PATH, ...paths)
}

// 开发环境使用 chatbox-dev:// 协议，避免和正式版冲突
const PROTOCOL_SCHEME = process.defaultApp ? 'chatbox-dev' : 'chatbox'

if (MAIN_RUNTIME_POLICY.registerProtocolClient) {
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(PROTOCOL_SCHEME, process.execPath, [path.resolve(process.argv[1])])
    }
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL_SCHEME)
  }
  log.info(`📱 URL Scheme registered: ${PROTOCOL_SCHEME}://`)
} else {
  log.info('URL Scheme registration skipped in QA mode')
}

// --------- 全局变量 ---------

let mainWindow: BrowserWindow | null = null
// macOS delivers the URL that launched the app through open-url before the startup window exists;
// it is held here and opened once startup has created the window.
let startupWindowCreated = false
let startupDeepLink: string | undefined
let taskCloseProtected = false
let taskQuitRequested = false
let tray: Tray | null = null

// --------- 快捷键 ---------

/**
 * 将渲染层的 shortcut 转化成 electron 支持的格式
 * react-hotkeys-hook 的快捷键格式参考： https://react-hotkeys-hook.vercel.app/docs/documentation/useHotkeys/basic-usage#modifiers--special-keys
 * Electron 的快捷键格式参考： https://www.electronjs.org/docs/latest/api/accelerator
 */
function normalizeShortcut(shortcut: string) {
  if (!shortcut) {
    return ''
  }
  let keys = shortcut.split('+')
  keys = keys.map((key) => {
    switch (key) {
      case 'mod':
        return 'CommandOrControl'
      case 'option':
        return 'Alt'
      case 'backquote':
        return '`'
      default:
        return key
    }
  })
  return keys.join('+')
}

/**
 * 检查快捷键是否有效
 * @param shortcut 快捷键字符串
 * @returns 是否为有效的快捷键
 */
function isValidShortcut(shortcut: string): boolean {
  if (!shortcut) {
    return false
  }
  const keys = shortcut.split('+')
  // 检查是否至少包含一个非修饰键
  const hasNonModifier = keys.some((key) => {
    const normalizedKey = key.trim().toLowerCase()
    return ![
      'mod',
      'command',
      'cmd',
      'control',
      'ctrl',
      'commandorcontrol',
      'option',
      'alt',
      'shift',
      'super',
    ].includes(normalizedKey)
  })
  return hasNonModifier
}

function registerShortcuts(shortcutSetting?: ShortcutSetting) {
  if (!MAIN_RUNTIME_POLICY.registerGlobalShortcuts) {
    return
  }
  if (!shortcutSetting) {
    shortcutSetting = getSettings().shortcuts
  }
  if (!shortcutSetting) {
    return
  }
  try {
    const quickToggle = normalizeShortcut(shortcutSetting.quickToggle)
    if (isValidShortcut(quickToggle)) {
      globalShortcut.register(quickToggle, () => showOrHideWindow())
    }
  } catch (error) {
    log.error('Failed to register shortcut [windowQuickToggle]:', error)
  }
}

function unregisterShortcuts() {
  if (!MAIN_RUNTIME_POLICY.registerGlobalShortcuts) {
    return
  }
  return globalShortcut.unregisterAll()
}

// --------- Tray 图标 ---------

/** Language and shortcut the current tray menu was built from. */
let trayMenuSignatureAtBuild: string | null = null

function createTray() {
  let iconPath = getAssetPath('icon.png')
  if (process.platform === 'darwin') {
    // 生成 iconTemplate.png 的命令
    // gm convert -background none ./iconTemplateRawPreview.png -resize 130% -gravity center -extent 512x512 iconTemplateRaw.png
    // gm convert ./iconTemplateRaw.png -colorspace gray -negate -threshold 50% -resize 16x16 -units PixelsPerInch -density 72 iconTemplate.png
    // gm convert ./iconTemplateRaw.png -colorspace gray -negate -threshold 50% -resize 64x64 -units PixelsPerInch -density 144 iconTemplate@2x.png
    iconPath = getAssetPath('iconTemplate.png')
  } else if (process.platform === 'win32') {
    iconPath = getAssetPath('icon.ico')
  }
  tray = new Tray(iconPath)
  tray.setToolTip('Chatbox')
  tray.setContextMenu(buildTrayContextMenu())
  trayMenuSignatureAtBuild = trayMenuSignature()
  tray.on('double-click', showOrHideWindow)
  return tray
}

/**
 * Tray menu in the application language, and with the current quick-toggle shortcut.
 * Built on demand so a language or shortcut change applies without restarting the app.
 */
function buildTrayContextMenu(): Menu {
  const settings = getSettings()
  return Menu.buildFromTemplate(
    buildTrayMenuTemplate({
      // Read the raw value: `getSettings()` always returns a language, so it would hide the
      // "nothing stored yet" case and never let the tray fall back on the OS locale.
      language: getStoredLanguage(),
      quickToggleAccelerator: settings.shortcuts?.quickToggle,
      onToggleWindow: showOrHideWindow,
      onQuit: () => app.quit(),
    })
  )
}

/** Values the tray menu is built from: a change in either one needs a rebuild. */
function trayMenuSignature(): string {
  return `${getStoredLanguage() ?? ''}|${getSettings().shortcuts?.quickToggle ?? ''}`
}

/**
 * Rebuild the tray menu after a settings change, so a new UI language (or quick-toggle
 * shortcut) shows up immediately instead of waiting for the tray to be recreated.
 * No-op when nothing relevant changed, or while no tray is alive (the common case: the tray
 * only exists while the window is hidden).
 */
function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) {
    return
  }
  const signature = trayMenuSignature()
  if (signature === trayMenuSignatureAtBuild) {
    return
  }
  try {
    tray.setContextMenu(buildTrayContextMenu())
    trayMenuSignatureAtBuild = signature
    log.info('tray: context menu refreshed')
  } catch (e) {
    log.error('tray: failed to refresh context menu', e)
  }
}

function ensureTray() {
  if (!MAIN_RUNTIME_POLICY.createTray) {
    return
  }
  if (tray) {
    log.info('tray: already exists')
    return tray
  }
  try {
    createTray()
    log.info('tray: created')
  } catch (e) {
    log.error('tray: failed to create', e)
  }
}

function destroyTray() {
  if (!tray) {
    log.info('tray: skip destroy because it does not exist')
    return
  }
  try {
    tray.destroy()
    tray = null
    trayMenuSignatureAtBuild = null
    log.info('tray: destroyed')
  } catch (e) {
    log.error('tray: failed to destroy', e)
  }
}

// --------- 开发模式 ---------

if (process.env.NODE_ENV === 'production') {
  sourceMapSupport.install()
}

const isDebug = process.env.NODE_ENV === 'development' || process.env.DEBUG_PROD === 'true'

if (isDebug) {
  electronDebug()
}

// const installExtensions = async () => {
//     const installer = require('electron-devtools-installer')
//     const forceDownload = !!process.env.UPGRADE_EXTENSIONS
//     const extensions = ['REACT_DEVELOPER_TOOLS']

//     return installer
//         .default(
//             extensions.map((name) => installer[name]),
//             forceDownload
//         )
//         .catch(console.log)
// }

// --------- 窗口管理 ---------

async function createWindow() {
  if (isDebug) {
    // 不在安装 DEBUG 浏览器插件。可能不兼容，所以不如直接在网页里debug
    // await installExtensions()
  }

  const [state] = windowState.getState()
  if (MAIN_RUNTIME_POLICY.isQa) {
    const bounds = resolveQaWindowBounds({
      displays: screen.getAllDisplays().map((display) => ({ id: display.id, workArea: display.workArea })),
      cursor: screen.getCursorScreenPoint(),
      mode: getQaWindowPlacementMode({ CHATBOX_QA_WINDOW: process.env.CHATBOX_QA_WINDOW }),
    })
    state.x = bounds.x
    state.y = bounds.y
    state.width = bounds.width
    state.height = bounds.height
  }

  const qaWindowTitle = MAIN_RUNTIME_POLICY.qaTaskId ? `[QA:${MAIN_RUNTIME_POLICY.qaTaskId}] Chatbox` : undefined

  mainWindow = new BrowserWindow({
    show: false,
    ...(qaWindowTitle ? { title: qaWindowTitle } : {}),
    // remove the default titlebar
    titleBarStyle: 'hidden',
    // expose window controlls in Windows/Linux
    frame: false,
    trafficLightPosition: { x: 10, y: 13 },
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: windowState.minWidth,
    minHeight: windowState.minHeight,
    icon: getAssetPath('icon.png'),
    webPreferences: {
      spellcheck: true,
      webSecurity: false, // 其中一个作用是解决跨域问题
      allowRunningInsecureContent: false,
      preload:
        app.isPackaged || IS_HARMONY_BUILD
          ? path.join(__dirname, '../preload/index.js')
          : path.join(__dirname, '../../out/preload/index.js'),
    },
  })

  if (qaWindowTitle) {
    // Only block page overwrites — do not setTitle here. setTitle / document.title
    // re-emit page-title-updated and can re-enter under SPA navigations.
    mainWindow.on('page-title-updated', (event) => {
      event.preventDefault()
    })
    mainWindow.setTitle(qaWindowTitle)
  }

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    taskCloseProtected = false
    taskQuitRequested = false
    // The OS or the user ended the process; nothing in the renderer failed.
    if (details.reason === 'killed' || details.reason === 'clean-exit') {
      log.warn(`Renderer process exited: ${details.reason} (exit code ${details.exitCode})`)
      return
    }
    reportMainProcessError(new Error(`Renderer process exited unexpectedly: ${details.reason}`), {
      domain: 'renderer-process',
      extras: {
        exitCode: details.exitCode,
        reason: details.reason,
      },
      handled: false,
      operation: 'render_process_gone',
      priority: 'critical',
    })
  })

  if (IS_HARMONY_BUILD) {
    mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
      if (level >= 2) {
        log.error(`[Harmony renderer] ${message} (${sourceId}:${line})`)
      }
    })
    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
      log.error(`[Harmony renderer] did-fail-load ${errorCode}: ${errorDescription}`)
    })
    const harmonyWindow = mainWindow as BrowserWindow & { setUseNativeFrame?: (visible: boolean) => void }
    if (typeof harmonyWindow.setUseNativeFrame === 'function') {
      harmonyWindow.setUseNativeFrame(false)
    }
    if (typeof mainWindow.setWindowButtonVisibility === 'function') {
      mainWindow.setWindowButtonVisibility(false)
    }
  }

  let hasShownMainWindow = false
  const showMainWindow = () => {
    if (hasShownMainWindow) {
      return
    }
    if (!mainWindow) {
      throw new Error('"mainWindow" is not defined')
    }
    hasShownMainWindow = true
    if (process.env.START_MINIMIZED) {
      mainWindow.minimize()
    } else if (MAIN_RUNTIME_POLICY.isQa) {
      // Map the window for Playwright without activating the app.
      mainWindow.showInactive()
    } else {
      if (state.mode === windowState.WindowMode.Maximized) {
        mainWindow.maximize()
      }
      if (state.mode === windowState.WindowMode.Fullscreen) {
        mainWindow.setFullScreen(true)
      }
      mainWindow.show()
    }
  }

  mainWindow.once('ready-to-show', showMainWindow)

  // Load the local URL for development or the local
  // html file for production
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(applyDevLaunchHashToUrl(process.env['ELECTRON_RENDERER_URL'], DEV_LAUNCH_HASH))
    // Vite can spend a while re-optimizing dependencies during development,
    // especially under x64 emulation on Windows ARM64. Show the window while
    // navigation is in progress instead of leaving it accessible only through
    // the tray until the renderer has finished its first paint.
    showMainWindow()
  } else if (DEV_LAUNCH_HASH) {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: DEV_LAUNCH_HASH })
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  // 窗口关闭时保存窗口大小与位置
  mainWindow.on('close', (event) => {
    if (taskCloseProtected) {
      event.preventDefault()
      mainWindow?.webContents.send('task-operation:close-requested')
      return
    }
    if (mainWindow) {
      windowState.saveState(mainWindow)
    }
  })

  mainWindow.on('closed', () => {
    taskCloseProtected = false
    taskQuitRequested = false
    mainWindow = null
  })

  // Send maximized state changes to renderer
  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window:maximized-changed', true)
  })

  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window:maximized-changed', false)
  })

  mainWindow.on('focus', () => {
    mainWindow?.webContents.send('window:focused')
  })

  const menuBuilder = new MenuBuilder(mainWindow)
  menuBuilder.buildMenu()

  // Open urls in the user's browser
  mainWindow.webContents.setWindowOpenHandler((edata) => {
    shell.openExternal(edata.url)
    return { action: 'deny' }
  })

  // 隐藏 Windows, Linux 应用顶部的菜单栏
  // https://www.computerhope.com/jargon/m/menubar.htm
  mainWindow.setMenuBarVisibility(false)

  // 网络问题
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        // 'Content-Security-Policy': ['default-src \'self\'']
        // 'Content-Security-Policy': ['*'], // 为了支持代理
      },
    })
  })

  // 监听系统主题更新
  nativeTheme.on('updated', () => {
    mainWindow?.webContents.send('system-theme-updated')
  })

  return mainWindow
}

async function showOrHideWindow() {
  if (!mainWindow) {
    await createWindow()
    return
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore()
    mainWindow.focus()
    mainWindow.webContents.send('window-show')
  } else if (mainWindow?.isFocused()) {
    // 解决MacOS全屏下隐藏将黑屏的问题
    if (mainWindow.isFullScreen()) {
      mainWindow.setFullScreen(false)
    }
    mainWindow.hide()
    // mainWindow.minimize()
  } else {
    // 解决MacOS下无法聚焦的问题
    mainWindow.hide()
    mainWindow.show()
    mainWindow.focus()
    // 解决MacOS全屏下无法聚焦的问题
    mainWindow.webContents.send('window-show')
  }
}

// --------- 应用管理 ---------

const quitForInstallRequested = process.platform === 'win32' && isQuitForInstallRequested(process.argv)
const gotTheLock = MAIN_RUNTIME_POLICY.requestSingleInstanceLock ? app.requestSingleInstanceLock() : true

if (quitForInstallRequested) {
  log.info('installer: quit helper instance exiting')
  app.quit()
} else if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', async (_event, commandLine, _workingDirectory) => {
    if (process.platform === 'win32' && isQuitForInstallRequested(commandLine)) {
      log.info('installer: running instance received quit request')
      app.quit()
      return
    }

    // on windows and linux, the deep link is passed in the command line
    const url = commandLine.find((arg) => arg.startsWith('chatbox://') || arg.startsWith('chatbox-dev://'))

    if (url) {
      // Deep Link 场景：总是显示并聚焦窗口
      if (!mainWindow) {
        // 窗口未创建，立即创建
        await createWindow()
      }

      if (mainWindow) {
        if (mainWindow.isMinimized()) {
          mainWindow.restore()
        }
        mainWindow.show()
        mainWindow.focus()

        // 确保窗口加载完成后再处理 Deep Link
        if (mainWindow.webContents.isLoading()) {
          mainWindow.webContents.once('did-finish-load', () => {
            if (mainWindow) {
              handleDeepLink(mainWindow, url)
            }
          })
        } else {
          handleDeepLink(mainWindow, url)
        }
      }
    } else {
      // 非 Deep Link 场景：切换显示/隐藏
      await showOrHideWindow()
    }
  })

  app.on('window-all-closed', () => {
    if (IS_HARMONY_BUILD) {
      exitHarmonyApp()
    }
  })

  app
    .whenReady()
    .then(async () => {
      // Main is a separate JS context from the renderer, so it selects its own Chatbox API origin.
      startChatboxAPIOriginProbing({ fetch: mainFetch })
      await knowledgeBaseInitPromise
      await createWindow()
      startupWindowCreated = true
      await initializeSessionAttachmentRagAfterAppReady()
      ensureTray()
      // HarmonyOS HAP updates are distributed outside electron-updater.
      if (MAIN_RUNTIME_POLICY.startAppUpdater) {
        new AppUpdater(() => mainWindow)
      }

      // 处理启动时的 Deep Link：macOS 来自窗口创建前的 open-url 事件，Windows/Linux 来自命令行参数
      const url =
        process.platform === 'darwin'
          ? startupDeepLink
          : process.argv.find((arg) => arg.startsWith('chatbox://') || arg.startsWith('chatbox-dev://'))
      startupDeepLink = undefined
      if (url && mainWindow) {
        // 确保窗口加载完成后再处理 Deep Link
        if (mainWindow.webContents.isLoading()) {
          mainWindow.webContents.once('did-finish-load', () => {
            if (mainWindow) {
              handleDeepLink(mainWindow, url)
            }
          })
        } else {
          handleDeepLink(mainWindow, url)
        }
      }
      app.on('activate', () => {
        // On macOS it's common to re-create a window in the app when the
        // dock icon is clicked and there are no other windows open.
        if (mainWindow === null) {
          createWindow()
        }
        if (mainWindow && !mainWindow.isVisible()) {
          mainWindow.show()
          mainWindow.focus()
        }
      })
      // 监听窗口大小位置变化的代码，很大程度参考了 VSCODE 的实现 /Users/benn/Documents/w/vscode/src/vs/platform/windows/electron-main/windowsStateHandler.ts
      // When a window looses focus, save all windows state. This allows to
      // prevent loss of window-state data when OS is restarted without properly
      // shutting down the application (https://github.com/microsoft/vscode/issues/87171)
      app.on('browser-window-blur', () => {
        if (mainWindow) {
          windowState.saveState(mainWindow)
        }
      })
      registerShortcuts()
      proxy.init()
      app.on('will-quit', () => {
        try {
          unregisterShortcuts()
        } catch (e) {
          log.error('shortcut: failed to unregister', e)
        }
        mcpIpc.closeAllTransports()
        destroyTray()
      })
      app.on('before-quit', (event) => {
        if (taskCloseProtected) {
          event.preventDefault()
          taskQuitRequested = true
          mainWindow?.webContents.send('task-operation:close-requested')
          return
        }
        destroyTray()
      })
    })
    .catch((err: unknown) => {
      log.error('App initialization failed:', err)
      reportMainProcessError(err, {
        domain: 'application',
        handled: false,
        operation: 'app_initialization',
        priority: 'critical',
      })
    })
}

// macos uses this event to handle deep links
app.on('open-url', async (_event, url) => {
  if (!startupWindowCreated) {
    startupDeepLink = url
    return
  }
  if (!mainWindow) {
    // 窗口未创建，立即创建
    await createWindow()
  }

  if (mainWindow) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore()
    }
    mainWindow.show()
    mainWindow.focus()

    // 确保窗口加载完成后再处理 Deep Link
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', () => {
        if (mainWindow) {
          handleDeepLink(mainWindow, url)
        }
      })
    } else {
      handleDeepLink(mainWindow, url)
    }
  }
})

// --------- IPC 监听 ---------

registerFileTransferIpc()

ipcMain.handle('getStoreValue', (event, key) => {
  return store.get(key)
})
ipcMain.handle('setStoreValue', (event, key, dataJson) => {
  // 仅在传输层用 JSON 序列化，存储层用原生数据，避免存储层 JSON 损坏后无法自动处理的情况
  const data = JSON.parse(dataJson)
  const result = store.set(key, data)
  if (key === 'settings') {
    refreshTrayMenu()
  }
  return result
})
ipcMain.handle('delStoreValue', (event, key) => {
  return store.delete(key)
})
ipcMain.handle('getAllStoreValues', (event) => {
  return JSON.stringify(store.store)
})
ipcMain.handle('getAllStoreKeys', (event) => {
  return Object.keys(store.store)
})
ipcMain.handle('setAllStoreValues', (event, dataJson) => {
  const data = JSON.parse(dataJson)
  store.store = { ...store.store, ...data }
  if ('settings' in data) {
    refreshTrayMenu()
  }
})

ipcMain.handle('getStoreBlob', async (event, key) => {
  return getStoreBlob(key)
})
ipcMain.handle('setStoreBlob', async (event, key, value: string) => {
  return setStoreBlob(key, value)
})
ipcMain.handle('delStoreBlob', async (event, key) => {
  return delStoreBlob(key)
})
ipcMain.handle('listStoreBlobKeys', async (event) => {
  return listStoreBlobKeys()
})

ipcMain.handle('getVersion', () => {
  return app.getVersion()
})
ipcMain.handle('getPlatform', () => {
  return IS_HARMONY_BUILD ? 'harmony' : process.platform
})
ipcMain.handle('getArch', () => {
  return process.arch
})
ipcMain.handle('getHostname', () => {
  return os.hostname()
})
ipcMain.handle('getDeviceName', () => {
  if (process.platform === 'darwin') {
    try {
      const { execSync } = require('child_process')
      const computerName = execSync('scutil --get ComputerName', { encoding: 'utf8' }).trim()
      return computerName || os.hostname()
    } catch (error) {
      return os.hostname()
    }
  } else if (process.platform === 'win32') {
    return process.env.COMPUTERNAME || os.hostname()
  } else {
    return os.hostname()
  }
})
ipcMain.handle('getLocale', () => {
  try {
    return app.getLocale()
  } catch (e: unknown) {
    return ''
  }
})
ipcMain.handle('openLink', (event, link) => {
  return shell.openExternal(link)
})
ipcMain.handle('window:is-focused', () => {
  return Boolean(mainWindow?.isFocused())
})
ipcMain.handle('ensureShortcutConfig', (event, json) => {
  const config: ShortcutSetting = JSON.parse(json)
  unregisterShortcuts()
  registerShortcuts(config)
})

ipcMain.handle('shouldUseDarkColors', () => nativeTheme.shouldUseDarkColors)

ipcMain.handle('ensureProxy', (event, json) => {
  const config: { proxy?: string } = JSON.parse(json)
  return proxy.ensure(config.proxy)
})

ipcMain.handle('relaunch', () => {
  app.relaunch()
  app.quit()
})

ipcMain.handle('analysticTrackingEvent', (event, dataJson) => {
  const data = JSON.parse(dataJson)
  analystic.event(data.name, data.params).catch((e) => {
    log.error('analystic_tracking_event', e)
  })
})

ipcMain.handle('getConfig', (event) => {
  return getConfig()
})

ipcMain.handle('getSettings', (event) => {
  return getSettings()
})

ipcMain.handle('shouldShowAboutDialogWhenStartUp', (event) => {
  const currentVersion = app.getVersion()
  if (store.get('lastShownAboutDialogVersion', '') === currentVersion) {
    return false
  }
  store.set('lastShownAboutDialogVersion', currentVersion)
  return true
})

ipcMain.handle('appLog', (event, dataJson) => {
  const data: { level: string; message: string } = JSON.parse(dataJson)
  data.message = 'APP_LOG: ' + data.message
  switch (data.level) {
    case 'info':
      log.info(data.message)
      break
    case 'error':
      log.error(data.message)
      break
    default:
      log.info(data.message)
  }
})

ipcMain.handle('exportLogs', async () => {
  try {
    const fsPromises = await import('fs/promises')
    const logPath = log.transports.file.getFile()?.path
    if (!logPath) {
      return ''
    }
    const content = await fsPromises.readFile(logPath, 'utf-8')
    return content
  } catch (error) {
    log.error('Failed to export logs:', error)
    return ''
  }
})

ipcMain.handle('clearLogs', async () => {
  try {
    const fsPromises = await import('fs/promises')
    const logPath = log.transports.file.getFile()?.path
    if (logPath) {
      await fsPromises.writeFile(logPath, '', 'utf-8')
    }
  } catch (error) {
    log.error('Failed to clear logs:', error)
  }
})

ipcMain.handle('ensureAutoLaunch', (event, enable: boolean) => {
  if (isDebug) {
    log.info('ensureAutoLaunch: skip by debug mode')
    return
  }
  return autoLauncher.ensure(enable)
})

ipcMain.handle('parseFileLocally', async (event, dataJSON: string) => {
  const params: { filePath: string } = JSON.parse(dataJSON)
  try {
    const data = await parseFile(params.filePath)
    return JSON.stringify({ text: data, isSupported: true })
  } catch (e) {
    log.error(`parseFileLocally failed: "${params.filePath}"`, e)
    // Forward a known parser error code (e.g. password-protected / too large) so
    // the renderer can show an accurate message; keep other errors generic.
    const errorCode = e instanceof Error && KNOWN_LOCAL_PARSER_ERROR_CODES.has(e.message) ? e.message : undefined
    return JSON.stringify({ isSupported: false, errorCode })
  }
})

const FS_READ_DEFAULT_LINES = 500
const FS_READ_MAX_LINES = 2000
const FS_MAX_LINE_LENGTH = 2000
const FS_LIST_MAX_ENTRIES = 200

function truncateFsLine(line: string) {
  return line.length > FS_MAX_LINE_LENGTH ? `${line.slice(0, FS_MAX_LINE_LENGTH - 3)}...` : line
}

ipcMain.handle('fs:read', async (_event, params: { filePath: string; offset?: number; limit?: number }) => {
  try {
    const resolved = path.resolve(params.filePath)
    const stat = await fs.promises.stat(resolved)
    if (!stat.isFile()) {
      return { success: false, error: 'Path is not a file' }
    }

    const text = await fs.promises.readFile(resolved, 'utf8')
    const lines = text.split('\n')
    const startLine = Math.max(1, Math.floor(params.offset ?? 1))
    const limit = Math.min(FS_READ_MAX_LINES, Math.max(1, Math.floor(params.limit ?? FS_READ_DEFAULT_LINES)))
    const selected = lines.slice(startLine - 1, startLine - 1 + limit)
    const content = selected.map(truncateFsLine).join('\n')
    const truncatedLineCount = selected.filter((line) => line.length > FS_MAX_LINE_LENGTH).length
    const endLine = selected.length > 0 ? startLine + selected.length - 1 : startLine

    return {
      success: true,
      content,
      startLine,
      endLine,
      totalLines: lines.length,
      ...(truncatedLineCount > 0 ? { truncatedLineCount } : {}),
    }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
})

// Same read-only trust level as fs:read; the renderer downscales before anything is
// stored or sent, so the cap only guards against reading a huge file into memory.
ipcMain.handle('fs:read-image', async (_event, params: { filePath: string }) => {
  try {
    const resolved = path.resolve(params.filePath)
    const result = await readRegularFileBytesBounded(resolved, VIEW_IMAGE_MAX_READ_BYTES)
    if (!result.success && result.reason === 'not-regular-file') {
      return { success: false, error: 'Path is not a file' }
    }
    if (!result.success) {
      return { success: false, error: formatTooLargeFileRead(result, 'Image file') }
    }
    return { success: true, bytes: bufferToArrayBuffer(result.bytes) }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
})

ipcMain.handle('workspace:read-instructions', async (_event, directories: string[]) => {
  return loadWorkspaceInstructions(directories)
})

ipcMain.handle('fs:list', async (_event, params: { dirPath: string }) => {
  try {
    const resolved = path.resolve(params.dirPath)
    const entries = await fs.promises.readdir(resolved, { withFileTypes: true })
    const rows = await Promise.all(
      entries.slice(0, FS_LIST_MAX_ENTRIES).map(async (entry) => {
        const entryPath = path.join(resolved, entry.name)
        const stat = await fs.promises.stat(entryPath).catch(() => null)
        const type = entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other'
        const size = stat?.size ?? 0
        return `${type}\t${size}\t${entry.name}`
      })
    )
    const suffix =
      entries.length > FS_LIST_MAX_ENTRIES ? `\n... ${entries.length - FS_LIST_MAX_ENTRIES} more entries` : ''
    return { success: true, content: rows.join('\n') + suffix }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
})

ipcMain.handle(
  'fs:search',
  async (_event, params: { pattern: string; dirPath: string; regex?: boolean; include?: string }) => {
    return runRipgrepSearch({
      root: params.dirPath,
      pattern: params.pattern,
      regex: params.regex,
      include: params.include,
    })
  }
)

ipcMain.handle('fs:write', async (_event, params: { filePath: string; content: string }) => {
  try {
    const resolved = path.resolve(params.filePath)
    await writeTextFile(resolved, params.content)
    return { success: true }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
})

ipcMain.handle('fs:edit', async (_event, params: FileEditRequest) => editTextFile(params))

ipcMain.handle('parseUrl', async (event, url: string) => {
  // const result = await readability(url, { maxLength: 1000 })
  // const key = 'parseUrl-' + uuidv4()
  // await setStoreBlob(key, result.text)
  // return JSON.stringify({ key, title: result.title })
  return JSON.stringify({ key: '', title: '' })
})

ipcMain.handle('isFullscreen', () => {
  return mainWindow?.isFullScreen() || false
})

ipcMain.handle('setFullscreen', (event, enable: boolean) => {
  if (!mainWindow) {
    return
  }
  if (enable) {
    mainWindow.setFullScreen(true)
  } else {
    // 解决MacOS全屏下隐藏将黑屏的问题
    if (mainWindow.isFullScreen()) {
      mainWindow.setFullScreen(false)
    }
    mainWindow.hide()
  }
})

ipcMain.handle('switch-theme', (event, theme: 'dark' | 'light') => {
  if (!mainWindow || process.platform !== 'darwin' || typeof mainWindow.setTitleBarOverlay !== 'function') {
    return
  }
  mainWindow.setTitleBarOverlay({
    color: theme === 'dark' ? '#282828' : 'white',
    symbolColor: theme === 'dark' ? 'white' : 'black',
  })
})

ipcMain.handle('dialog:openDirectory', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory', 'createDirectory'],
    title: 'Select Working Directory',
  })
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true }
  }
  return { canceled: false, path: result.filePaths[0] }
})

ipcMain.handle('window:minimize', () => {
  mainWindow?.minimize()
})

ipcMain.handle('window:maximize', () => {
  mainWindow?.maximize()
})

ipcMain.handle('window:unmaximize', () => {
  mainWindow?.unmaximize()
})

function closeMainWindow() {
  if (IS_HARMONY_BUILD) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      windowState.saveState(mainWindow)
    }
    setImmediate(() => {
      exitHarmonyApp()
    })
    return
  }
  mainWindow?.close()
}

ipcMain.handle('window:close', () => {
  if (taskCloseProtected) {
    mainWindow?.webContents.send('task-operation:close-requested')
    return
  }
  closeMainWindow()
})

ipcMain.handle('task-operation:set-active', (event, active: unknown) => {
  if (event.sender !== mainWindow?.webContents || typeof active !== 'boolean') return
  taskCloseProtected = active
})

ipcMain.handle('task-operation:finish-close', (event, confirmed: unknown) => {
  if (event.sender !== mainWindow?.webContents || typeof confirmed !== 'boolean') return
  const quit = taskQuitRequested
  taskQuitRequested = false
  if (!confirmed) return
  taskCloseProtected = false
  if (quit) app.quit()
  else closeMainWindow()
})

ipcMain.handle('window:is-maximized', () => {
  return mainWindow?.isMaximized()
})

registerSandboxHandlers()
registerSkillsHandlers()
registerOAuthHandlers()
registerAgentPersonaHandlers()
if (!IS_HARMONY_BUILD) {
  registerDesktopDirectRequestHandlers()
  registerBuiltInBrowserHandlers()
}
