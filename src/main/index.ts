import { app, BrowserWindow, screen, ipcMain, globalShortcut, Tray, Menu, nativeImage, clipboard, powerMonitor, dialog, protocol, net, shell, Notification } from 'electron'
import { execFileSync } from 'child_process'
import { basename, dirname, extname, join } from 'path'
import { pathToFileURL } from 'url'
import * as fs from 'fs'
import {
  IPC_CHANNELS,
  WindowState,
  Memo,
  AppSettings,
  DEFAULT_SETTINGS,
  MemoCopyRequest,
  ClipboardCopyResult,
  StorageInfo,
  StorageMigrationResult
} from '../shared/types'
import {
  buildMemoClipboardFormats,
  buildMemoCliText,
  createClipboardCopyResult,
  createMemoClipboardPayload,
  shouldIncludeNativeClipboardImage
} from '../shared/memoClipboard'
import { initDatabase, closeDatabase, getCloudDatabase, getAllMemos, createMemo, updateMemo, deleteMemo, getDeletedMemos, restoreMemo, hardDeleteMemo, exportToJSON, inspectDatabaseFile, getDueReminders, markReminderFired } from './database'
import { CloudController } from './cloudController'
import { saveImage, getImageBase64, getImageBuffer, getExistingImagePath, deleteImage, exportImage, ensureThumbnail } from './image'
import { constrainWindowBounds, getFixedPositionBounds, loadWindowState, saveWindowState } from './window-state'
import { migrateStorageData, resolveStorageInfo } from './storage'
import { createSnipastePreview, preserveSnipastePath } from './snipaste'
import { getMissingPackagedRuntimeFiles } from './login-startup'

// 与 electron-builder appId 保持一致，Windows 免安装包的 toast 通知需要显式 AUMID。
if (process.platform === 'win32') app.setAppUserModelId('com.focusmemo.app')

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let defaultUserDataPath = ''
let storageInfo: StorageInfo | null = null
let cloudController: CloudController | null = null
let quittingCloud = false

function cloudWindowVisible(): boolean {
  return !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !windowState.isHidden
}

function nudgeCloudSync(): void {
  if (!cloudController) return
  if (cloudWindowVisible()) cloudController.noteLocalChange()
  else cloudController.schedule()
}

async function initCloudController(): Promise<void> {
  const controller = new CloudController(
    getCloudDatabase(),
    async () => {
      const [active, deleted] = await Promise.all([getAllMemos(), getDeletedMemos()])
      return [...active, ...deleted]
    },
    app.getPath('userData'),
    result => mainWindow?.webContents.send(IPC_CHANNELS.SYNC_COMPLETE, result)
  )
  cloudController = controller
  controller.setWindowVisible(cloudWindowVisible())
  await controller.resume()
}
let isAlwaysOnTop = true
let savedBounds: Electron.Rectangle | null = null  // 保存隐藏前的位置
let moveTimeout: NodeJS.Timeout | null = null  // 防抖定时器
let resizeTimeout: NodeJS.Timeout | null = null
let lastClickTime = 0  // 用于检测双击
const DEFAULT_WINDOW_WIDTH = 480
const DEFAULT_WINDOW_HEIGHT = 720
const WINDOW_MIN_WIDTH = 280
const WINDOW_MIN_HEIGHT = 300
const DEFAULT_WINDOW_TOP_OFFSET = 100
const DEFAULT_WINDOW_RIGHT_OFFSET = 20
let windowState: WindowState = {
  x: 100,
  y: 100,
  width: DEFAULT_WINDOW_WIDTH,
  height: DEFAULT_WINDOW_HEIGHT,
  isHidden: false,
  hiddenEdge: null
}

const HIDDEN_VISIBLE_WIDTH = 8

// 图片资源协议：memo-img://thumb/<文件名> 取缩略图，memo-img://full/<文件名> 取原图
const IMAGE_PROTOCOL_SCHEME = 'memo-img'

protocol.registerSchemesAsPrivileged([
  {
    scheme: IMAGE_PROTOCOL_SCHEME,
    privileges: { standard: true, secure: true, stream: true }
  }
])

function registerImageProtocol(): void {
  protocol.handle(IMAGE_PROTOCOL_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const variant = url.host
      const filename = decodeURIComponent(url.pathname.replace(/^\//, ''))

      if (typeof filename !== 'string' || basename(filename) !== filename) {
        return new Response(null, { status: 400 })
      }

      const filePath = variant === 'thumb'
        ? await ensureThumbnail(filename)
        : getExistingImagePath(filename)

      if (!filePath) {
        return new Response(null, { status: 404 })
      }

      return net.fetch(pathToFileURL(filePath).toString())
    } catch (error) {
      console.error('memo-img protocol error:', error)
      return new Response(null, { status: 500 })
    }
  })
}
const ALWAYS_ON_TOP_LEVEL = 'screen-saver' as const
const RESIZE_SETTLE_DELAY = 80
const SILENT_STARTUP_ARG = '--focus-memo-silent-startup'
const LOGIN_ITEM_NAME = 'FocusMemo'
const LEGACY_LOGIN_ITEM_NAMES = ['electron.app.Electron', 'Electron']
const WINDOWS_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const PACKAGED_EXE_NAME = '专注备忘录.exe'

function getRegExePath(): string {
  return process.env.SystemRoot
    ? join(process.env.SystemRoot, 'System32', 'reg.exe')
    : 'reg.exe'
}

function isDevelopmentElectronExecutable(executablePath: string): boolean {
  return executablePath
    .replace(/\//g, '\\')
    .replace(/^"|"$/g, '')
    .toLowerCase()
    .endsWith('\\node_modules\\electron\\dist\\electron.exe')
}

function getCommandExecutable(command: string): string {
  const trimmed = command.trim()
  if (trimmed.startsWith('"')) {
    const closingQuoteIndex = trimmed.indexOf('"', 1)
    return closingQuoteIndex > 1 ? trimmed.slice(1, closingQuoteIndex) : trimmed
  }

  return trimmed.split(/\s+/)[0] || trimmed
}

function getPackagedExecutablePath(): string | null {
  if (!isDevelopmentElectronExecutable(process.execPath)) {
    return process.execPath
  }

  const desktopDir = join(dirname(process.execPath), '..', '..', '..')
  const packagedExecutable = join(desktopDir, 'release', 'win-unpacked', PACKAGED_EXE_NAME)
  return fs.existsSync(packagedExecutable) ? packagedExecutable : null
}

function isDevelopmentElectronStartupCommand(value: string | null): boolean {
  return Boolean(value && isDevelopmentElectronExecutable(getCommandExecutable(value)))
}

function getSilentStartupCommand(): string | null {
  const executablePath = getPackagedExecutablePath()
  return executablePath ? `"${executablePath}" ${SILENT_STARTUP_ARG}` : null
}

function readWindowsRunValue(name: string): string | null {
  try {
    const output = execFileSync(
      getRegExePath(),
      ['query', WINDOWS_RUN_KEY, '/v', name],
      { encoding: 'utf8', windowsHide: true }
    )
    const valueLine = output
      .split(/\r?\n/)
      .find(line => line.trimStart().startsWith(name))

    if (!valueLine) {
      return null
    }

    const match = valueLine.match(new RegExp(`^\\s*${name}\\s+REG_\\w+\\s*(.*)$`))
    return match ? match[1].trim() : null
  } catch {
    return null
  }
}

function writeWindowsRunValue(name: string, value: string): void {
  execFileSync(
    getRegExePath(),
    ['add', WINDOWS_RUN_KEY, '/v', name, '/t', 'REG_SZ', '/d', value, '/f'],
    { stdio: 'ignore', windowsHide: true }
  )
}

function deleteWindowsRunValue(name: string): void {
  try {
    execFileSync(
      getRegExePath(),
      ['delete', WINDOWS_RUN_KEY, '/v', name, '/f'],
      { stdio: 'ignore', windowsHide: true }
    )
  } catch {
    // Missing Run values are already disabled.
  }
}

function removeEmptyLegacyWindowsRunValues(): void {
  LEGACY_LOGIN_ITEM_NAMES.forEach(name => {
    if (readWindowsRunValue(name) === '') {
      deleteWindowsRunValue(name)
    }
  })
}

function removeDevelopmentElectronWindowsRunValues(): void {
  ;[LOGIN_ITEM_NAME, ...LEGACY_LOGIN_ITEM_NAMES].forEach(name => {
    if (isDevelopmentElectronStartupCommand(readWindowsRunValue(name))) {
      deleteWindowsRunValue(name)
    }
  })
}

function hasEmptyWindowsRunStartup(): boolean {
  return readWindowsRunValue(LOGIN_ITEM_NAME) === ''
    || LEGACY_LOGIN_ITEM_NAMES.some(name => readWindowsRunValue(name) === '')
}

function hasDevelopmentElectronWindowsRunStartup(): boolean {
  return [LOGIN_ITEM_NAME, ...LEGACY_LOGIN_ITEM_NAMES]
    .some(name => isDevelopmentElectronStartupCommand(readWindowsRunValue(name)))
}

function hasWindowsRunStartup(): boolean {
  const value = readWindowsRunValue(LOGIN_ITEM_NAME)
  return Boolean(
    value
    && value.includes(SILENT_STARTUP_ARG)
    && !isDevelopmentElectronStartupCommand(value)
  )
}

function setWindowsRunStartup(enabled: boolean): void {
  removeEmptyLegacyWindowsRunValues()
  removeDevelopmentElectronWindowsRunValues()

  if (enabled) {
    const command = getSilentStartupCommand()
    if (!command) {
      console.warn('Skip login startup: packaged Focus Memo executable was not found; keeping existing startup setting.')
      return
    }

    const executablePath = getPackagedExecutablePath()
    if (!executablePath) {
      console.warn('Skip login startup: packaged Focus Memo executable path could not be resolved; keeping existing startup setting.')
      return
    }

    const missing = getMissingPackagedRuntimeFiles(dirname(executablePath))
    if (missing.length > 0) {
      console.warn(`Disable login startup: packaged Focus Memo is incomplete. Missing: ${missing.join(', ')}`)
      deleteWindowsRunValue(LOGIN_ITEM_NAME)
      return
    }

    writeWindowsRunValue(LOGIN_ITEM_NAME, command)
    return
  }

  deleteWindowsRunValue(LOGIN_ITEM_NAME)
}

function createLoginItemOptions(args: string[] = []): Electron.LoginItemSettingsOptions {
  return {
    path: process.execPath,
    args
  }
}

function getDefaultLoginItemSettings() {
  return app.getLoginItemSettings(createLoginItemOptions())
}

function getSilentLoginItemSettings() {
  return app.getLoginItemSettings(createLoginItemOptions([SILENT_STARTUP_ARG]))
}

function isOpenAtLoginEnabled(): boolean {
  const defaultSettings = getDefaultLoginItemSettings()
  const silentSettings = getSilentLoginItemSettings()
  const electronSettingsEnabled = defaultSettings.openAtLogin
    || defaultSettings.executableWillLaunchAtLogin
    || silentSettings.openAtLogin
    || silentSettings.executableWillLaunchAtLogin

  if (process.platform === 'win32') {
    return hasWindowsRunStartup()
      || hasEmptyWindowsRunStartup()
      || electronSettingsEnabled
  }

  return electronSettingsEnabled
}

function setOpenAtLogin(enabled: boolean): void {
  if (process.platform === 'win32') {
    setWindowsRunStartup(enabled)
    return
  }

  app.setLoginItemSettings({
    openAtLogin: false,
    name: LOGIN_ITEM_NAME,
    path: process.execPath
  })
  app.setLoginItemSettings({
    openAtLogin: false,
    name: LOGIN_ITEM_NAME,
    path: process.execPath,
    args: [SILENT_STARTUP_ARG]
  })

  if (enabled) {
    app.setLoginItemSettings({
      openAtLogin: true,
      openAsHidden: true,
      name: LOGIN_ITEM_NAME,
      path: process.execPath,
      args: [SILENT_STARTUP_ARG]
    })
  }
}

function normalizeOpenAtLoginForSilentStartup(): void {
  const shouldKeepStartup = isOpenAtLoginEnabled() || hasDevelopmentElectronWindowsRunStartup()

  if (process.platform === 'win32') {
    removeEmptyLegacyWindowsRunValues()
    removeDevelopmentElectronWindowsRunValues()
  }

  if (shouldKeepStartup) {
    setOpenAtLogin(true)
  }
}

function shouldStartSilently(): boolean {
  const defaultSettings = getDefaultLoginItemSettings()
  const silentSettings = getSilentLoginItemSettings()

  return process.argv.includes(SILENT_STARTUP_ARG)
    || defaultSettings.wasOpenedAtLogin
    || defaultSettings.wasOpenedAsHidden
    || silentSettings.wasOpenedAtLogin
    || silentSettings.wasOpenedAsHidden
}

function isSilentStartupArgv(argv: string[]): boolean {
  return argv.includes(SILENT_STARTUP_ARG)
}

function showMainWindowFromUserAction(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }

  if (windowState.isHidden) {
    showFromEdge()
  }

  safeShow()
  safeFocus()
}

// 确保窗口不出现在任务栏
function ensureSkipTaskbar() {
  if (mainWindow) {
    mainWindow.setSkipTaskbar(true)
  }
}

function syncAlwaysOnTop(moveToTop = false) {
  if (!mainWindow) {
    return
  }

  if (isAlwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, ALWAYS_ON_TOP_LEVEL)
    if (moveToTop && mainWindow.isVisible()) {
      mainWindow.moveTop()
    }
  } else {
    mainWindow.setAlwaysOnTop(false)
  }

  ensureSkipTaskbar()
}

function updateWindowStateBounds(bounds: Electron.Rectangle) {
  windowState = {
    ...windowState,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height
  }
}

function getPersistableBounds(): Electron.Rectangle | null {
  if (windowState.isHidden && savedBounds) {
    return savedBounds
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    return null
  }

  return mainWindow.getBounds()
}

function scheduleResizeEnd() {
  if (resizeTimeout) {
    clearTimeout(resizeTimeout)
  }

  resizeTimeout = setTimeout(() => {
    resizeTimeout = null
    const bounds = getPersistableBounds()
    if (bounds) {
      updateWindowStateBounds(bounds)
      persistWindowBounds(bounds)
    }
  }, RESIZE_SETTLE_DELAY)
}

function scheduleMoveEnd() {
  if (moveTimeout) {
    clearTimeout(moveTimeout)
  }

  moveTimeout = setTimeout(() => {
    moveTimeout = null
    const bounds = getPersistableBounds()
    if (!bounds) {
      return
    }

    updateWindowStateBounds(bounds)
    persistWindowBounds(bounds)
  }, RESIZE_SETTLE_DELAY)
}

// 安全地显示窗口（显示后重新隐藏任务栏图标）
function safeShow() {
  if (mainWindow) {
    mainWindow.show()
    syncAlwaysOnTop(true)
  }
}

function safeFocus() {
  if (mainWindow) {
    mainWindow.focus()
    syncAlwaysOnTop(true)
  }
}

function configureStorageDirectory(): void {
  defaultUserDataPath = app.getPath('userData')
  storageInfo = resolveStorageInfo(defaultUserDataPath)

  if (storageInfo.currentDir !== defaultUserDataPath) {
    app.setPath('userData', storageInfo.currentDir)
  }

  if (storageInfo.error) {
    console.warn(storageInfo.error)
  }
}

// 设置存储
function getSettingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

function loadSettings(): AppSettings {
  try {
    const path = getSettingsPath()
    if (fs.existsSync(path)) {
      const data = fs.readFileSync(path, 'utf-8')
      return { ...DEFAULT_SETTINGS, ...JSON.parse(data) }
    }
  } catch (error) {
    console.error('Failed to load settings:', error)
  }
  return { ...DEFAULT_SETTINGS }
}

function saveSettings(settings: AppSettings): void {
  try {
    fs.writeFileSync(getSettingsPath(), JSON.stringify(settings, null, 2))
  } catch (error) {
    console.error('Failed to save settings:', error)
  }
}

function getWindowStatePath(): string {
  return join(app.getPath('userData'), 'window-state.json')
}

function getDefaultWindowBounds(workArea: Electron.Rectangle) {
  return constrainWindowBounds(
    {
      x: workArea.x + workArea.width - DEFAULT_WINDOW_WIDTH - DEFAULT_WINDOW_RIGHT_OFFSET,
      y: workArea.y + DEFAULT_WINDOW_TOP_OFFSET,
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT
    },
    workArea,
    {
      minWidth: WINDOW_MIN_WIDTH,
      minHeight: WINDOW_MIN_HEIGHT
    }
  )
}

function persistWindowBounds(bounds: Electron.Rectangle): void {
  if (windowState.isHidden) {
    return
  }

  savedBounds = { ...bounds }
  saveWindowState(getWindowStatePath(), bounds)
}

function persistCurrentWindowBounds(): void {
  const bounds = getPersistableBounds()
  if (!bounds) {
    return
  }

  updateWindowStateBounds(bounds)
  savedBounds = { ...bounds }
  saveWindowState(getWindowStatePath(), bounds)
}

function createWindow(options: { showOnCreate?: boolean } = {}) {
  const showOnCreate = options.showOnCreate ?? true
  const primaryDisplay = screen.getPrimaryDisplay()
  const defaultBounds = getDefaultWindowBounds(primaryDisplay.workArea)
  const persistedWindowBounds = loadWindowState(
    getWindowStatePath(),
    defaultBounds,
    {
      minWidth: WINDOW_MIN_WIDTH,
      minHeight: WINDOW_MIN_HEIGHT
    }
  )
  const targetDisplay = screen.getDisplayMatching(persistedWindowBounds)
  const restoredBounds = constrainWindowBounds(
    persistedWindowBounds,
    targetDisplay.workArea,
    {
      minWidth: WINDOW_MIN_WIDTH,
      minHeight: WINDOW_MIN_HEIGHT
    }
  )

  savedBounds = { ...restoredBounds }
  updateWindowStateBounds(restoredBounds)

  mainWindow = new BrowserWindow({
    width: windowState.width,
    height: windowState.height,
    x: windowState.x,
    y: windowState.y,
    frame: false,
    transparent: false,
    show: showOnCreate,
    alwaysOnTop: isAlwaysOnTop,
    skipTaskbar: true,
    resizable: true,
    maximizable: false,
    roundedCorners: false,
    backgroundColor: '#F8FAFC',
    minWidth: WINDOW_MIN_WIDTH,
    minHeight: WINDOW_MIN_HEIGHT,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  syncAlwaysOnTop()

  // 外链防护：正文链接只经 shell.openExternal 打开，禁止应用窗口新建子窗口或跳转到外部页面
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow?.webContents.getURL() || ''
    let allowed = false
    try {
      const target = new URL(url)
      const base = new URL(current)
      allowed = base.protocol === 'file:'
        ? target.protocol === 'file:' && target.pathname === base.pathname
        : target.origin === base.origin
    } catch {
      allowed = false
    }
    if (!allowed) event.preventDefault()
  })

  // 开发环境加载本地服务器
  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
    // 仅在开发环境打开 DevTools
    // mainWindow.webContents.openDevTools({ mode: 'detach' })
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // 窗口移动结束 - 自动边缘吸附功能已禁用
  // mainWindow.on('moved', () => { ... })

  // 双击窗口弹出（通过 focus 事件检测）
  mainWindow.on('focus', () => {
    syncAlwaysOnTop(true)

    if (windowState.isHidden) {
      const now = Date.now()
      if (now - lastClickTime < 400) {
        // 双击检测成功，弹出窗口
        showFromEdge()
      }
      lastClickTime = now
    }
  })

  mainWindow.on('show', () => {
    syncAlwaysOnTop(true)
    cloudController?.setWindowVisible(cloudWindowVisible())
  })

  mainWindow.on('hide', () => {
    cloudController?.setWindowVisible(false)
  })

  mainWindow.on('move', () => {
    scheduleMoveEnd()
  })

  mainWindow.on('resize', () => {
    scheduleResizeEnd()
  })

  mainWindow.on('close', () => {
    persistCurrentWindowBounds()
  })

  mainWindow.on('closed', () => {
    if (moveTimeout) {
      clearTimeout(moveTimeout)
      moveTimeout = null
    }
    if (resizeTimeout) {
      clearTimeout(resizeTimeout)
      resizeTimeout = null
    }
    mainWindow = null
  })
}

function showFromEdge() {
  if (!mainWindow || !windowState.isHidden) return

  const display = screen.getPrimaryDisplay()
  const { x: screenX, y: screenY, width: screenWidth } = display.workArea

  windowState.isHidden = false
  cloudController?.setWindowVisible(cloudWindowVisible())

  // 恢复到之前保存的位置，或默认位置
  if (savedBounds) {
    switch (windowState.hiddenEdge) {
      case 'left':
        mainWindow.setBounds({ x: screenX + 20 })
        break
      case 'right':
        mainWindow.setBounds({ x: screenX + screenWidth - savedBounds.width - 20 })
        break
      case 'top':
        mainWindow.setBounds({ y: screenY + 20 })
        break
    }
  }
  windowState.hiddenEdge = null
}

function createTrayIcon(): Electron.NativeImage {
  // 创建 16x16 蓝色备忘录图标
  // 使用 Buffer 创建简单的蓝色方块带白色线条
  const size = 16
  const data = Buffer.alloc(size * size * 4) // RGBA

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4

      // 圆角矩形边界检测
      const inRect = x >= 2 && x < 14 && y >= 1 && y < 15
      const isCorner = (
        (x === 2 && y === 1) || (x === 13 && y === 1) ||
        (x === 2 && y === 14) || (x === 13 && y === 14)
      )

      // 白色横线（模拟文本行）
      const isLine1 = y >= 4 && y <= 5 && x >= 4 && x < 12
      const isLine2 = y >= 7 && y <= 8 && x >= 4 && x < 10
      const isLine3 = y >= 10 && y <= 11 && x >= 4 && x < 11

      if (inRect && !isCorner) {
        if (isLine1 || isLine2 || isLine3) {
          // 白色线条
          data[idx] = 255     // R
          data[idx + 1] = 255 // G
          data[idx + 2] = 255 // B
          data[idx + 3] = 255 // A
        } else {
          // 蓝色背景 (#3B82F6)
          data[idx] = 59      // R
          data[idx + 1] = 130 // G
          data[idx + 2] = 246 // B
          data[idx + 3] = 255 // A
        }
      } else {
        // 透明
        data[idx] = 0
        data[idx + 1] = 0
        data[idx + 2] = 0
        data[idx + 3] = 0
      }
    }
  }

  return nativeImage.createFromBuffer(data, { width: size, height: size })
}

function createTray() {
  const icon = createTrayIcon()
  tray = new Tray(icon)

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '显示/隐藏',
      click: () => {
        if (mainWindow) {
          if (!windowState.isHidden && mainWindow.isVisible()) {
            mainWindow.hide()
          } else {
            showMainWindowFromUserAction()
          }
        }
      }
    },
    {
      label: '始终置顶',
      type: 'checkbox',
      checked: isAlwaysOnTop,
      click: (menuItem) => {
        isAlwaysOnTop = menuItem.checked
        syncAlwaysOnTop(true)
      }
    },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: isOpenAtLoginEnabled(),
      click: (menuItem) => {
        setOpenAtLogin(menuItem.checked)
      }
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        app.quit()
      }
    }
  ])

  tray.setToolTip('专注备忘录')
  tray.setContextMenu(contextMenu)

  tray.on('click', () => {
    if (mainWindow) {
      showMainWindowFromUserAction()
    }
  })
}

function registerShortcuts() {
  // 全局快捷键呼出/隐藏窗口（左手单手操作）
  globalShortcut.register('Alt+Q', () => {
    if (mainWindow) {
      const display = screen.getPrimaryDisplay()
      const bounds = mainWindow.getBounds()
      const target = getFixedPositionBounds(loadSettings().fixedPosition, bounds, display.workArea)

      // 判断窗口是否已在当前固定位置且可见且聚焦
      const isAtFixedPosition = !windowState.isHidden
        && mainWindow.isVisible()
        && mainWindow.isFocused()
        && Math.abs(bounds.x - target.x) < 5
        && Math.abs(bounds.y - target.y) < 5

      if (isAtFixedPosition) {
        // 已激活且在固定位置，隐藏窗口
        mainWindow.hide()
        return
      }

      // 重置隐藏状态
      if (windowState.isHidden) {
        windowState.isHidden = false
        windowState.hiddenEdge = null
      }

      mainWindow.setBounds(target)
      safeShow()
      safeFocus()
      mainWindow.webContents.send('window:focus-input')
    }
  })
}

let reminderTimer: NodeJS.Timeout | null = null
// 系统通知不可用/失败时，窗口内提示每个 (待办, 提醒时间) 每次运行只发一次，避免每 30 秒重复弹出。
const reminderFallbackSent = new Set<string>()

function sendReminderFallback(row: { id: string; content: string; remindAt: string }): void {
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return
  const key = `${row.id}|${row.remindAt}`
  if (reminderFallbackSent.has(key)) return
  reminderFallbackSent.add(key)
  const body = row.content.replace(/\s+/g, ' ').trim().slice(0, 120) || '有一条待办到时间了'
  mainWindow.webContents.send(IPC_CHANNELS.REMINDER_FALLBACK, { title: '专注备忘提醒', body })
}

async function checkDueReminders(): Promise<void> {
  try {
    const rows = await getDueReminders(Date.now())
    if (!rows.length) return
    if (!Notification.isSupported()) {
      // 系统不支持通知时不标记已提醒，窗口可见时在窗口内提示一次
      for (const row of rows) sendReminderFallback(row)
      return
    }
    for (const row of rows) {
      const body = row.content.replace(/\s+/g, ' ').trim().slice(0, 120) || '有一条待办到时间了'
      const notification = new Notification({ title: '专注备忘提醒', body })
      let settled = false
      const markFired = () => {
        if (settled) return
        settled = true
        void markReminderFired(row.id, row.remindAt, new Date().toISOString()).catch((error) => {
          console.error('Mark reminder fired failed:', error)
        })
      }
      notification.on('show', markFired)
      notification.on('click', () => {
        markFired()
        showMainWindowFromUserAction()
      })
      notification.on('failed', (_event, error) => {
        settled = true
        console.error('Reminder notification failed:', row.id, error)
        // 通知未展示时不记为已提醒，下次轮询会重试；窗口可见时就地提示一次
        sendReminderFallback(row)
      })
      notification.show()
    }
  } catch (error) {
    console.error('Reminder check failed:', error)
  }
}

function startReminderScheduler(): void {
  if (reminderTimer) return
  reminderTimer = setInterval(() => { void checkDueReminders() }, 30_000)
  setTimeout(() => { void checkDueReminders() }, 5_000)
}

function setupIPC() {
  // 可执行文件/脚本/快捷方式不直接打开，避免正文里的路径被误点后执行程序
  const BLOCKED_OPEN_EXTENSIONS = new Set([
    '.exe', '.bat', '.cmd', '.com', '.ps1', '.psm1', '.psd1', '.ps1xml', '.lnk', '.msi', '.msp',
    '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.scr', '.pif', '.url', '.hta', '.mshta', '.cpl',
    '.reg', '.jar', '.msc', '.appref-ms', '.inf', '.scf', '.chm', '.py', '.pyw', '.pyc'
  ])

  ipcMain.handle(IPC_CHANNELS.LINK_OPEN_URL, async (_, raw: string) => {
    try {
      const url = new URL(raw)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
      await shell.openExternal(url.href)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle(IPC_CHANNELS.LINK_OPEN_PATH, async (_, raw: string) => {
    if (typeof raw !== 'string' || raw.includes('\0')) return { ok: false, reason: 'invalid' }
    const trimmed = raw.trim()
    if (!/^[A-Za-z]:[\\/]/.test(trimmed) && !trimmed.startsWith('\\\\')) return { ok: false, reason: 'invalid' }
    // Windows 会忽略路径末尾的点和空格，先规范化再判断扩展名，避免 a.exe. 之类绕过黑名单
    const target = trimmed.replace(/[. ]+$/, '')
    if (target.length < 3) return { ok: false, reason: 'invalid' }
    if (BLOCKED_OPEN_EXTENSIONS.has(extname(target).toLowerCase())) {
      clipboard.writeText(raw)
      return { ok: false, reason: 'blocked' }
    }
    try {
      await fs.promises.access(target)
    } catch {
      clipboard.writeText(raw)
      return { ok: false, reason: 'missing' }
    }
    const error = await shell.openPath(target)
    if (error) {
      clipboard.writeText(raw)
      return { ok: false, reason: 'failed' }
    }
    return { ok: true }
  })

  // 窗口操作
  ipcMain.handle(IPC_CHANNELS.WINDOW_MINIMIZE, () => {
    mainWindow?.minimize()
  })

  ipcMain.handle(IPC_CHANNELS.WINDOW_HIDE, () => {
    mainWindow?.hide()
  })

  ipcMain.handle(IPC_CHANNELS.WINDOW_CLOSE, () => {
    app.quit()
  })

  ipcMain.handle(IPC_CHANNELS.WINDOW_TOGGLE_PIN, () => {
    isAlwaysOnTop = !isAlwaysOnTop
    syncAlwaysOnTop(true)
    return isAlwaysOnTop
  })

  ipcMain.handle(IPC_CHANNELS.WINDOW_GET_STATE, () => {
    return windowState
  })

  // 双击弹出窗口
  ipcMain.on('window:show-from-edge', () => {
    showFromEdge()
  })

  // 手动吸附到右边缘
  ipcMain.handle('window:snap-to-edge', () => {
    if (!mainWindow || windowState.isHidden) return false

    const bounds = mainWindow.getBounds()
    const display = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y })
    const { x: screenX, width: screenWidth } = display.workArea

    // 保存当前位置用于恢复
    savedBounds = { ...bounds }

    // 吸附到右边缘
    windowState.hiddenEdge = 'right'
    windowState.isHidden = true
    cloudController?.setWindowVisible(false)
    mainWindow.setBounds({ x: screenX + screenWidth - HIDDEN_VISIBLE_WIDTH })
    return true
  })

  // 获取应用路径
  ipcMain.handle(IPC_CHANNELS.APP_GET_PATH, (_, name: string) => {
    return app.getPath(name as any)
  })

  // 数据库操作
  ipcMain.handle(IPC_CHANNELS.MEMO_GET_ALL, () => {
    return getAllMemos()
  })

  ipcMain.handle(IPC_CHANNELS.MEMO_ADD, async (_, memo: Memo) => {
    const result = await createMemo(memo)
    cloudController?.noteLocalChange()
    return result
  })

  ipcMain.handle(IPC_CHANNELS.MEMO_UPDATE, async (_, { id, updates, expected }: { id: string; updates: Partial<Memo>; expected?: Memo }) => {
    const result = await updateMemo(id, updates, expected)
    cloudController?.noteLocalChange()
    return result
  })

  ipcMain.handle(IPC_CHANNELS.MEMO_DELETE, async (_, id: string) => {
    const result = await deleteMemo(id)
    cloudController?.noteLocalChange()
    return result
  })

  ipcMain.handle(
    IPC_CHANNELS.CLIPBOARD_COPY_MEMO,
    (_, request: MemoCopyRequest): ClipboardCopyResult => {
      try {
        const validImages: Array<{
          nativeImage: Electron.NativeImage
          dataUrl: string
          pngHex: string
          width: number
          height: number
        }> = []
        let missingImageCount = 0

        request.attachments.forEach((filename) => {
          if (typeof filename !== 'string' || basename(filename) !== filename) {
            missingImageCount += 1
            return
          }

          const sourceBuffer = getImageBuffer(filename)
          if (!sourceBuffer) {
            missingImageCount += 1
            return
          }

          const image = nativeImage.createFromBuffer(sourceBuffer)
          if (image.isEmpty()) {
            missingImageCount += 1
            return
          }

          const pngBuffer = image.toPNG()
          const size = image.getSize()
          validImages.push({
            nativeImage: image,
            dataUrl: `data:image/png;base64,${pngBuffer.toString('base64')}`,
            pngHex: pngBuffer.toString('hex'),
            width: size.width,
            height: size.height
          })
        })

        const payload = createMemoClipboardPayload(
          request.content,
          request.priority,
          request.tags,
          validImages.length
        )
        const formats = buildMemoClipboardFormats(payload, validImages)
        const clipboardData: Electron.Data = {
          text: formats.text,
          html: formats.html,
          rtf: formats.rtf
        }

        if (validImages[0] && shouldIncludeNativeClipboardImage(formats.text, validImages.length)) {
          clipboardData.image = validImages[0].nativeImage
        }

        clipboard.write(clipboardData)

        return createClipboardCopyResult(
          validImages.length + missingImageCount,
          validImages.length
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.error('Failed to copy memo to clipboard:', error)
        return createClipboardCopyResult(request.attachments.length, 0, message)
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CLIPBOARD_COPY_MEMO_FOR_CLI,
    (_, request: MemoCopyRequest): ClipboardCopyResult => {
      try {
        const imagePaths: string[] = []
        let missingImageCount = 0

        request.attachments.forEach((filename) => {
          const imagePath = getExistingImagePath(filename)
          if (imagePath) {
            imagePaths.push(imagePath)
          } else {
            missingImageCount += 1
          }
        })

        clipboard.writeText(buildMemoCliText(
          request.content,
          request.tags,
          imagePaths
        ))

        return createClipboardCopyResult(
          imagePaths.length + missingImageCount,
          imagePaths.length
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.error('Failed to copy memo for CLI:', error)
        return createClipboardCopyResult(request.attachments.length, 0, message)
      }
    }
  )

  // 回收站操作
  ipcMain.handle('memo:get-deleted', () => {
    return getDeletedMemos()
  })

  ipcMain.handle('memo:restore', async (_, id: string) => {
    const result = await restoreMemo(id)
    cloudController?.noteLocalChange()
    return result
  })

  ipcMain.handle('memo:hard-delete', async (_, id: string) => {
    const result = await hardDeleteMemo(id)
    cloudController?.noteLocalChange()
    return result
  })

  // 导出数据
  ipcMain.handle('memo:export', () => {
    return exportToJSON()
  })

  // 同步操作
  ipcMain.handle(IPC_CHANNELS.SYNC_START, async () => {
    return cloudController!.sync()
  })

  ipcMain.handle(IPC_CHANNELS.SYNC_START_BACKGROUND, async () => {
    setImmediate(() => { void cloudController!.sync() })
    return { started: true }
  })

  ipcMain.handle(IPC_CHANNELS.SYNC_STATUS, () => {
    return cloudController!.status()
  })

  ipcMain.handle(IPC_CHANNELS.SYNC_CONFIG, async (_, config: { url: string }) => {
    await cloudController!.save(config)
    return true
  })

  ipcMain.handle('sync:get-config', () => {
    return cloudController!.view()
  })
  ipcMain.handle('sync:preview', () => cloudController!.preview())
  ipcMain.handle('sync:confirm', (_, ticket: string) => cloudController!.confirm(ticket))
  ipcMain.on('sync:online', () => nudgeCloudSync())

  // 设置操作
  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, () => {
    return loadSettings()
  })

  ipcMain.handle(IPC_CHANNELS.SETTINGS_SET, (_, settings: AppSettings) => {
    saveSettings(preserveSnipastePath(loadSettings(), settings))
    return true
  })

  // 图片操作
  const previewWithSnipaste = createSnipastePreview({
    readPath: () => loadSettings().snipastePath,
    savePath: (snipastePath) => saveSettings({ ...loadSettings(), snipastePath }),
    choosePath: async () => {
      const options: Electron.OpenDialogOptions = {
        title: '选择 Snipaste',
        properties: ['openFile'],
        filters: [{ name: 'Snipaste', extensions: ['exe'] }]
      }
      const result = mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options)
      return result.canceled ? null : result.filePaths[0] || null
    }
  })

  ipcMain.handle(IPC_CHANNELS.IMAGE_PREVIEW, async (_, filename: string) => {
    try {
      const imagePath = getExistingImagePath(filename)
      if (!imagePath) throw new Error('图片不存在')
      return await previewWithSnipaste.preview(imagePath)
    } catch (error) {
      console.error('Failed to preview image with Snipaste:', error)
      const options: Electron.MessageBoxOptions = {
        type: 'error',
        title: '预览',
        message: error instanceof Error ? error.message : '预览失败',
        buttons: ['确定']
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        await dialog.showMessageBox(mainWindow, options)
      } else {
        await dialog.showMessageBox(options)
      }
      return false
    }
  })

  // 后台预热 Snipaste 就绪状态（PowerShell 探测约 1 秒），延后到窗口起来之后，免得拖慢启动。
  setTimeout(() => { void previewWithSnipaste.prewarm() }, 1500)

  ipcMain.handle('image:save', async (_, base64: string) => {
    const settings = loadSettings()
    // 移除 data URL 前缀
    const base64Data = base64.replace(/^data:image\/\w+;base64,/, '')
    const buffer = Buffer.from(base64Data, 'base64')
    return await saveImage(buffer, {
      compress: settings.imageCompression,
      maxSize: settings.imageMaxSize,
      maxWidth: settings.imageMaxWidth
    })
  })

  ipcMain.handle('image:get', (_, filename: string) => {
    return getImageBase64(filename)
  })

  ipcMain.handle('image:delete', async (_, filename: string) => {
    if (await getCloudDatabase().isImageReferenced(filename)) return false
    deleteImage(filename)
    return true
  })

  ipcMain.handle('image:copy', (_, filename: string) => {
    try {
      const buffer = getImageBuffer(filename)
      if (!buffer) {
        return false
      }

      const image = nativeImage.createFromBuffer(buffer)
      if (image.isEmpty()) {
        return false
      }

      clipboard.writeImage(image)
      return true
    } catch (error) {
      console.error('Failed to copy image:', error)
      return false
    }
  })

  ipcMain.handle('image:copy-path', (_, filename: string) => {
    try {
      const imagePath = getExistingImagePath(filename)
      if (!imagePath) {
        return false
      }

      // 路径加引号，便于直接粘贴到 CLI / 终端
      clipboard.writeText(`"${imagePath}"`)
      return true
    } catch (error) {
      console.error('Failed to copy image path:', error)
      return false
    }
  })

  // 用系统默认程序打开原图
  ipcMain.handle('image:open-external', async (_, filename: string) => {
    try {
      const imagePath = getExistingImagePath(filename)
      if (!imagePath) {
        return false
      }

      // openPath 成功返回空串，失败返回错误信息
      const error = await shell.openPath(imagePath)
      if (error) {
        console.error('Failed to open image externally:', error)
        return false
      }
      return true
    } catch (error) {
      console.error('Failed to open image externally:', error)
      return false
    }
  })

  ipcMain.handle('image:paste-from-clipboard', async () => {
    const settings = loadSettings()
    const image = clipboard.readImage()
    if (image.isEmpty()) {
      return null
    }
    const buffer = image.toPNG()
    return await saveImage(buffer, {
      compress: settings.imageCompression,
      maxSize: settings.imageMaxSize,
      maxWidth: settings.imageMaxWidth
    })
  })

  // 保存图片到本地
  ipcMain.handle('image:save-to-file', async (_, filename: string) => {
    const ext = filename.split('.').pop() || 'png'
    const result = await dialog.showSaveDialog(mainWindow!, {
      title: '保存图片',
      defaultPath: `图片_${Date.now()}.${ext}`,
      filters: [
        { name: '图片', extensions: ['png', 'jpg', 'jpeg'] }
      ]
    })

    if (result.canceled || !result.filePath) {
      return false
    }

    return exportImage(filename, result.filePath)
  })

  ipcMain.handle(IPC_CHANNELS.STORAGE_GET_INFO, (): StorageInfo => {
    storageInfo = resolveStorageInfo(defaultUserDataPath || app.getPath('userData'))
    return storageInfo
  })

  ipcMain.handle(IPC_CHANNELS.STORAGE_CHOOSE_DIRECTORY, async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: '选择新的数据目录',
      properties: ['openDirectory', 'createDirectory']
    })

    if (result.canceled || !result.filePaths[0]) {
      return null
    }

    return result.filePaths[0]
  })

  ipcMain.handle(
    IPC_CHANNELS.STORAGE_MIGRATE,
    async (_, targetDir: string): Promise<StorageMigrationResult> => {
      const sourceDir = app.getPath('userData')
      const defaultDir = defaultUserDataPath || sourceDir

      await cloudController?.beginStorageMigration()
      await closeDatabase()
      const result = await migrateStorageData(sourceDir, targetDir, defaultDir, { inspectDatabase: inspectDatabaseFile })

      if (!result.success) {
        await initDatabase()
        await initCloudController()
        return result
      }

      setTimeout(() => {
        app.relaunch()
        app.exit(0)
      }, 300)
      return result
    }
  )
}

function startApp(): Promise<void> {
  const startSilently = shouldStartSilently()
  configureStorageDirectory()
  normalizeOpenAtLoginForSilentStartup()
  return initDatabase().then(async () => {
    registerImageProtocol()
    createWindow({ showOnCreate: !startSilently })
    createTray()
    registerShortcuts()
    setupIPC()
    await initCloudController()
    startReminderScheduler()
    powerMonitor.on('resume', () => nudgeCloudSync())

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
      }
    })
  })
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    if (isSilentStartupArgv(argv)) {
      return
    }

    showMainWindowFromUserAction()
  })

  app.whenReady().then(startApp).catch(error => {
    console.error('Failed to initialize application:', error)
    app.quit()
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', event => {
  if (quittingCloud) return
  event.preventDefault()
  quittingCloud = true
  void (async () => {
    try {
      await cloudController?.stop()
    } finally {
      await closeDatabase()
    }
    app.quit()
  })().catch(error => {
    console.error('Failed to close application database worker:', error)
    app.quit()
  })
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
})
