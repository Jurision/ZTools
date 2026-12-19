import {
  pickPanelAsset,
  panelTargetKey,
  type PanelEntry,
  preparePanelShortcut,
  applyPanelShortcut,
  type PanelDraft
} from './superPanelShortcuts'
import { normalizePanelFolders } from '../../shared/superPanelFolders.js'
import {
  wheelHit,
  validPageSize,
  wheelPages,
  dwellReady,
  dwellMs,
  type WheelPointer,
  listenWheel,
  wheelBounds,
  wheelKey,
  profileKey,
  wheelProfiles,
  appKey,
  wheelLayout,
  type Edge,
  type Slot,
  type Point
} from './panelWheel'
import { mousePrefs, mouseKey, type MousePrefs } from '../../shared/mouseControls'
import { wheelSettings, wheelSettingsKey } from '../../shared/wheelSettings'
import { readPanelSelection } from './panelSelection'
import { sendPanelHotkey } from './panelHotkey'
import { resolvePanelIcons } from './superPanelIcons'
import { app, BrowserWindow, ipcMain, Notification, screen, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { parsePanelWebsite } from '../../shared/superPanelWebsite'
import { getPreloadPath, getRendererPath } from '../utils/appBundlePath'
import { is } from '@electron-toolkit/utils'
import {
  ClipboardMonitor,
  MouseMonitor,
  WindowManager,
  type FileLocationWindowInfo,
  type MouseMonitorResult
} from './native/index.js'
import { launchApp } from './commandLauncher/index.js'
import databaseAPI from '../api/shared/database.js'
import dndManager from './dndManager.js'
import pluginsAPI from '../api/renderer/plugins.js'
import windowManager from '../managers/windowManager.js'
import clipboardManager, { type LastCopiedContent } from '../managers/clipboardManager.js'
import type { PluginManager } from '../managers/pluginManager.js'
import { applyWindowMaterial, getDefaultWindowMaterial } from '../utils/windowUtils.js'
import providerManager from './provider/providerManager.js'
import { filterSuperPanelPinnedCommands } from './superPanelPinnedCommands.js'
import { decodeFileUrlToPath } from '../utils/common'
import { shouldKeepMainWindowHiddenForLaunch } from '../../shared/pluginLaunch'
import { isBackgroundTest } from './backgroundTestMode'

import {
  MIN_SUPER_PANEL_SIZE,
  normalizeSuperPanelSize,
  resolveSuperPanelBounds
} from './superPanelLayout'

const SUPER_PANEL_SIZE_KEY = 'super-panel-window-size'

// 模拟复制后等待剪贴板更新的时间窗口
const CLIPBOARD_WAIT_MS = 180

// 剪贴板内容类型
interface ClipboardContent {
  type: 'text' | 'image' | 'file'
  text?: string
  image?: string // base64
  files?: Array<{ path: string; name: string; isDirectory: boolean }>
}

interface BlockedApp {
  app: string
  bundleId?: string
  label?: string
}

interface SuperPanelConfig {
  enabled: boolean
  mouseButton: 'middle' | 'right' | 'back' | 'forward'
  longPressMs: number
  blockedApps: BlockedApp[]
}

/**
 * 超级面板管理器
 * 负责鼠标监听、模拟复制、创建超级面板窗口、与主窗口通信搜索
 */
export class SuperPanelManager {
  private wheel: BrowserWindow | null = null
  private wheelReady = false
  private stopWheel?: () => void
  private wheelTimer?: NodeJS.Timeout
  private updateWheelDelay?: (ms: number, names?: string[], prefs?: MousePrefs) => void
  private editingProfile = ''
  /** Send a snapshot outside the input hook.
   * @returns Nothing.
   */
  public syncMouse() {
    this.updateWheelDelay?.(
      wheelSettings(databaseAPI.dbGet(wheelSettingsKey)).holdMs,
      this.config.blockedApps.map((b) => b.app),
      mousePrefs(databaseAPI.dbGet(mouseKey))
    )
  }
  private setHelperRetained?: (active: boolean) => void
  private setHelperVisible?: (active: boolean) => void
  private wheelId = 0
  private wheelSession?: WheelPointer & {
    id: number
    lastPoint: Point
    owner: number
    slots: Slot[]
    pages: Slot[][]
    controls: MousePrefs
    page: number
    parent?: { pages: Slot[][]; page: number }
    group?: string
    blocked?: number
    started: number
    info: FileLocationWindowInfo
  }
  private wheelOptions?: Slot[]

  /**
   * Read independent favorites, leaving the regular panel (including disabled entries) intact.
   * @param app Optional foreground application name.
   * @returns Slots and import choices.
   */
  private wheelData(app = '') {
    const profiles = wheelProfiles(databaseAPI.dbGet(profileKey))
    const data = profiles[appKey(app)] ?? databaseAPI.dbGet(wheelKey)
    const result = wheelLayout(
      databaseAPI.dbGet('super-panel-pinned'),
      data,
      pluginsAPI.getDisabledPluginSet()
    )
    if (!Array.isArray(data) && result.choices.length) databaseAPI.dbPut(wheelKey, result.slots)
    return result
  }

  /**
   * Prewarm a non-activating view. It receives clicks only after a center release.
   * @returns Nothing.
   */
  private prepareWheel() {
    if (this.disposed || this.wheel) return
    const win = new BrowserWindow({
      width: 304,
      height: 304,
      show: false,
      transparent: true,
      alwaysOnTop: true,
      frame: false,
      hasShadow: false,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      webPreferences: {
        preload: getPreloadPath(),
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    this.wheel = win
    win.setIgnoreMouseEvents(true)
    win.webContents.on('did-finish-load', () => {
      if (this.wheel === win) this.wheelReady = true
    })
    win.on('closed', () => {
      this.wheel = null
      this.wheelReady = false
      this.cancelWheel()
    })
    if (is.dev && process.env.ELECTRON_RENDERER_URL)
      void win.loadURL(process.env.ELECTRON_RENDERER_URL + '/super-panel.html?wheel=1')
    else void win.loadFile(getRendererPath('super-panel.html'), { query: { wheel: '1' } })
  }

  /**
   * End a hold before dispatch, so duplicate releases cannot run twice.
   * @returns Nothing.
   */
  private cancelWheel() {
    clearInterval(this.wheelTimer)
    if (this.wheelSession?.retained) this.setHelperRetained?.(false)
    if (this.wheelSession) this.setHelperVisible?.(false)
    this.wheelSession = undefined
    if (this.wheel && !this.wheel.isDestroyed()) {
      this.wheel.setIgnoreMouseEvents(true)
      this.wheel.hide()
    }
  }

  /**
   * Sample only during a live gesture. Leaving the rim cancels even if the cursor returns.
   * @param p Current logical position.
   * @returns Nothing.
   */
  private moveWheel(p: Point) {
    const s = this.wheelSession
    if (!s) return
    if (Date.now() - s.started > 30000) {
      this.cancelWheel()
      return
    }
    s.lastPoint = p
    const i = wheelHit(s, p)
    if (i === null) {
      this.cancelWheel()
      return
    }
    if (s.blocked === i) return
    s.blocked = undefined
    const old = s.selected
    const ready = dwellReady(s, i, performance.now(), s.controls.dwellMs)
    if (old !== i)
      this.wheel?.webContents.send('super-panel-data', { type: 'highlight', selected: i })
    if (s.slots[i]?.isFolder && performance.now() - s.since >= (s.controls.dwellMs || dwellMs))
      this.enterGroup(i)
    else if (ready && s.slots[i]) this.finishWheel(i)
  }

  /**
   * Keep the wheel open without capturing the middle button or activating the overlay.
   * @param p Release coordinate.
   * @returns Nothing.
   */
  private retainWheel(p: Point) {
    const s = this.wheelSession
    if (!s || !this.wheel) return
    s.retained = true
    this.setHelperRetained?.(true)
    s.selected = -1
    s.lastPoint = p
    this.wheel.webContents.send('super-panel-data', { type: 'retain', selected: -1 })
    this.wheel.setIgnoreMouseEvents(false)
    if (isBackgroundTest()) {
      // Feed only explicit fixture positions to the hidden overlay.
      this.wheelTimer = setInterval(() => this.moveWheel(s.lastPoint), 16)
    }
  }

  /**
   * Use a fresh target and release coordinates. No simulated copy or clipboard reads.
   * @param edge Validated physical gesture, or logical coordinates in isolated tests.
   * @returns Nothing.
   */
  private wheelInput(edge: Edge) {
    const test = isBackgroundTest()
    if (this.disposed || edge.kind === 'cancel') {
      this.cancelWheel()
      return
    }
    const point = test ? edge : screen.screenToDipPoint({ x: edge.x, y: edge.y })
    const active = test ? { hwnd: edge.owner, app: 'test' } : WindowManager.getActiveWindow()
    if (!active || active.hwnd !== edge.owner) {
      this.cancelWheel()
      return
    }
    if (edge.kind === 'begin') {
      this.cancelWheel()
      this.hotkeyGeneration++
      this.prepareWheel()
      if (
        !this.wheelReady ||
        !this.wheel ||
        (!test &&
          (dndManager.shouldIgnoreHotkeys() ||
            this.superPanelWindow?.isVisible() ||
            this.isWindowBlocked({ app: active.app || '', bundleId: active.bundleId })))
      )
        return
      const { slots } = this.wheelData(active.app)
      const disabled = pluginsAPI.getDisabledPluginSet()
      const available = slots.map((item) =>
        item?.type === 'plugin' && disabled.has(item.path || '') ? null : item
      )
      const controls = mousePrefs(databaseAPI.dbGet(mouseKey))
      const pages = wheelPages(available)
      const display = this.resolveWheelIcons(pages[0])
      const prefs = wheelSettings(databaseAPI.dbGet(wheelSettingsKey))
      this.wheel.setBounds(
        wheelBounds(point, screen.getDisplayNearestPoint(point).workArea, prefs.diameter)
      )
      const bounds = this.wheel.getContentBounds()
      this.wheelSession = {
        id: ++this.wheelId,
        owner: edge.owner,
        press: point,
        lastPoint: point,
        entered: false,
        retained: false,
        since: 0,
        outer: Math.min(bounds.width, bounds.height) / 2 - 12,
        radius: prefs.deadZone,
        origin: { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
        started: Date.now(),
        selected: -1,
        slots: pages[0],
        pages,
        page: 0,
        controls,
        info: active
      }

      this.wheel.webContents.send('super-panel-data', {
        type: 'wheel',
        id: this.wheelId,
        dwellMs: controls.dwellMs,
        keep: controls.retain,
        commands: display,
        total: pages.length,
        page: 0,
        prefs,
        selected: -1
      })
      if (!test) {
        this.wheel.showInactive()
        this.setHelperVisible?.(true)
        this.wheelTimer = setInterval(() => this.moveWheel(screen.getCursorScreenPoint()), 16)
        this.moveWheel(screen.getCursorScreenPoint())
      }
      return
    }
    const s = this.wheelSession
    if (!s) return
    if (edge.kind === 'next' || edge.kind === 'prev') {
      if (s.owner !== edge.owner) {
        this.cancelWheel()
        return
      }
      if (s.pages.length > 1) {
        s.lastPoint = point
        s.page = (s.page + (edge.kind === 'next' ? 1 : -1) + s.pages.length) % s.pages.length
        this.paintPage()
      }
      return
    }
    if (s.retained) return
    if (s.owner !== edge.owner || Date.now() - s.started > 30000) {
      this.cancelWheel()
      return
    }
    const hit = wheelHit(s, point)
    if (hit !== null && hit >= 0 && s.blocked === hit) {
      this.retainWheel(point)
      return
    }
    s.lastPoint = point
    if (hit !== null && s.slots[hit]?.isFolder) {
      this.enterGroup(hit)
      this.retainWheel(point)
      return
    }
    if (hit === -1) {
      if (!s.controls.retain) {
        this.cancelWheel()
        return
      }
      this.retainWheel(point)
      return
    }
    if (hit === null) {
      this.cancelWheel()
      return
    }
    // A fast flick may reach the slot before the first sample. Never fire a different neighbor.
    this.finishWheel(s.selected >= 0 ? s.selected : hit)
  }

  /** Refresh an existing gesture. A stationary pointer cannot execute a newly exposed child.
   * @returns Nothing.
   */
  private paintPage() {
    const s = this.wheelSession
    if (!s) return
    s.slots = s.pages[s.page]
    s.selected = -1
    s.blocked = wheelHit(s, s.lastPoint) ?? undefined
    s.id = ++this.wheelId
    this.wheel?.webContents.send('super-panel-data', {
      type: 'page',
      id: s.id,
      commands: this.resolveWheelIcons(s.slots),
      selected: -1,
      page: s.page,
      total: s.pages.length,
      group: s.group
    })
  }
  /** Open one live panel group in the same window.
   * @param sector Folder direction.
   * @returns Nothing.
   */
  private enterGroup(sector: number) {
    const s = this.wheelSession,
      folder = s?.slots[sector]
    if (!s || s.parent || !folder?.isFolder) return
    s.parent = { pages: s.pages, page: s.page }
    s.pages = wheelPages(folder.items ?? [])
    s.page = 0
    s.group = folder.name
    this.paintPage()
  }
  /**
   * Consume the session before any asynchronous launch, and verify the original target again.
   * @param sector Highlighted sector or directly clicked slot.
   * @returns Nothing.
   */
  private finishWheel(sector: number) {
    const s = this.wheelSession
    if (!s) return
    if (s.slots[sector]?.isFolder) {
      this.enterGroup(sector)
      return
    }
    this.cancelWheel()
    const test = isBackgroundTest()
    if (
      this.disposed ||
      Date.now() - s.started > 30000 ||
      (!test &&
        (WindowManager.getActiveWindow()?.hwnd !== s.owner ||
          dndManager.shouldIgnoreHotkeys() ||
          this.superPanelWindow?.isVisible()))
    )
      return
    const item = s.slots[sector]
    if (
      !item ||
      !item.path ||
      (item.type === 'plugin' && pluginsAPI.getDisabledPluginSet().has(item.path))
    )
      return
    if (item.type === 'panel-hotkey') {
      if (test) return
      const generation = ++this.hotkeyGeneration
      void sendPanelHotkey(item.path, [item], s.info, {
        hide: () => {},
        active: () => WindowManager.getActiveWindow(),
        cancelled: () => this.disposed || generation !== this.hotkeyGeneration,
        tap: (key, ...mods) =>
          WindowManager.getActiveWindow()?.hwnd === s.owner &&
          WindowManager.simulateKeyboardTap(key, ...mods)
      }).then((ok) => {
        if (!ok && !this.disposed && Notification.isSupported())
          new Notification({ title: '快捷轮盘', body: '窗口已切换或快捷键无法发送' }).show()
      })
      return
    }
    void this.launchPanelCommand(item, s.info, null).then((result) => {
      if (!result.success && !test && Notification.isSupported())
        new Notification({ title: '快捷轮盘', body: result.error || '无法打开快捷方式' }).show()
    })
  }

  /**
   * Resolve display icons without dropping the panel's fallback registrations.
   * @param slots Wheel positions.
   * @returns Artwork for each slot, never persisted as a replacement.
   */
  private resolveWheelIcons(slots: Slot[]) {
    const cached = databaseAPI.dbGet('cached-commands')
    const pins = databaseAPI.dbGet('super-panel-pinned')
    const entries = slots.map((item) => item ?? { name: '' })
    const all = resolvePanelIcons(
      [...entries, ...(Array.isArray(pins) ? pins : [])],
      Array.isArray(cached) ? cached : [],
      app.getPath('userData')
    )
    return slots.map((item, i) => (item ? all[i] : null))
  }
  private hotkeyGeneration = 0
  private hotkeyTarget: { hwnd?: number; pid?: number } | null = null
  private disposed = false
  private readonly ipcCleanups: Array<() => void> = []
  private pickingPanelAsset = false
  private superPanelWindow: BrowserWindow | null = null
  private mainWindow: BrowserWindow | null = null
  private pluginManager: PluginManager | null = null
  private windowReady = false
  private pendingMessages: Array<{ channel: string; data: any }> = []
  private windowCommandRequestId = 0
  private activeWindowCommandRequestId: number | null = null
  private config: SuperPanelConfig = {
    enabled: false,
    mouseButton: 'middle',
    longPressMs: 500,
    blockedApps: []
  }

  /**
   * 初始化超级面板管理器。
   * @param mainWindow 主窗口实例。
   * @param pluginManager 插件管理器，用于在主窗口显示前判断 feature 的 `mainHide` 配置。
   * @returns 无返回值。
   */
  init(mainWindow: BrowserWindow, pluginManager: PluginManager): void {
    if (this.disposed) return
    this.mainWindow = mainWindow
    this.pluginManager = pluginManager
    this.setupIPC()
    this.loadConfig()
    if (process.platform === 'win32' && process.versions.electron && !isBackgroundTest())
      this.stopWheel = listenWheel(
        (update, retain, visible) => {
          this.setHelperVisible = visible
          this.setHelperRetained = retain
          this.updateWheelDelay = update
          this.syncMouse()
          this.prepareWheel()
        },
        (edge) => this.wheelInput(edge),
        () => this.cancelWheel()
      )
  }

  /**
   * Append Explorer selections to the panel root and retain customized entries in their groups.
   * @param paths Paths supplied by the Windows SendTo destination.
   * @returns A promise resolved after the single layout update.
   * @throws If the database cannot save the updated layout.
   */
  async pinExplorerPaths(paths: string[]): Promise<void> {
    if (!paths.length || this.disposed) return
    const entries: PanelEntry[] = []
    let missing = 0
    for (const path of paths) {
      try {
        entries.push(await preparePanelShortcut({ kind: 'auto', path }))
      } catch {
        missing++
      }
    }
    if (this.disposed) return
    // Read after filesystem work, then merge and write synchronously so concurrent edits survive.
    const layout: PanelEntry[] = databaseAPI.dbGet('super-panel-pinned') ?? []
    const known = new Set(layout.flatMap((item) => item.items ?? [item]).map(panelTargetKey))
    const added = entries.filter((entry) => {
      const key = panelTargetKey(entry)
      if (known.has(key)) return false
      known.add(key)
      return true
    })
    if (added.length) {
      const saved = databaseAPI.dbPut('super-panel-pinned', [...layout, ...added])
      if (!saved?.ok) throw new Error('无法保存超级面板快捷方式')
      if (this.superPanelWindow?.isVisible()) this.loadPinnedCommands()
      this.mainWindow?.webContents.send('super-panel-pinned-changed')
    }
    if (!isBackgroundTest() && Notification.isSupported()) {
      const counts = [
        added.length && `已添加 ${added.length} 项`,
        entries.length > added.length && `已有 ${entries.length - added.length} 项`,
        missing && `${missing} 项无法读取`
      ]
      new Notification({
        title: '超级面板',
        body: counts.filter(Boolean).join('，'),
        silent: true
      }).show()
    }
  }

  /**
   * Stop owned input and IPC subscriptions before windows and storage are destroyed.
   * @returns No value; cleanup is idempotent even when a native stop operation fails.
   */
  cleanup(): void {
    if (this.disposed) return
    // Invalidate pending mouse/translation callbacks before stopping their producers.
    this.disposed = true
    this.stopWheel?.()
    this.cancelWheel()
    this.wheel?.destroy()
    this.activeWindowCommandRequestId = null
    this.windowReady = false
    this.pendingMessages = []
    this.currentClipboardContent = null
    this.currentWindowInfo = null
    try {
      this.stopMonitor()
    } catch (error) {
      console.error('[SuperPanel] 停止鼠标监听失败:', error)
    }
    for (const unsubscribe of this.ipcCleanups.splice(0)) {
      try {
        unsubscribe()
      } catch (error) {
        console.error('[SuperPanel] 清理 IPC 监听失败:', error)
      }
    }
    this.mainWindow = null
    this.pluginManager = null
  }

  /**
   * Own a guarded IPC event listener so shutdown removes only this manager's subscription.
   * @param channel Event channel.
   * @param listener Active manager's event callback.
   * @returns No value.
   */
  private onIPC(
    channel: string,
    listener: (event: Electron.IpcMainEvent, ...args: any[]) => void
  ): void {
    const guarded = (event: Electron.IpcMainEvent, ...args: any[]): void => {
      if (!this.disposed) listener(event, ...args)
    }
    ipcMain.on(channel, guarded)
    this.ipcCleanups.push(() => ipcMain.removeListener(channel, guarded))
  }

  /**
   * Own a guarded IPC request handler and remove it when this manager is disposed.
   * @param channel Request channel.
   * @param handler Active manager's request callback.
   * @returns No value.
   */
  private handleIPC(
    channel: string,
    handler: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => any
  ): void {
    ipcMain.handle(channel, (event, ...args) => {
      if (this.disposed) return undefined
      return handler(event, ...args)
    })
    this.ipcCleanups.push(() => ipcMain.removeHandler(channel))
  }

  /**
   * 从数据库加载配置并启动监听
   */
  private loadConfig(): void {
    try {
      const data = databaseAPI.dbGet('settings-general')
      if (data) {
        this.config = {
          enabled: data.superPanelEnabled ?? false,
          mouseButton: data.superPanelMouseButton ?? 'middle',
          longPressMs: data.superPanelLongPressMs ?? 500,
          blockedApps: data.superPanelBlockedApps ?? []
        }
        if (this.config.enabled) {
          this.startMonitor()
        }
        console.log('[SuperPanel] 超级面板配置已加载:', this.config)
      }
    } catch (error) {
      console.error('[SuperPanel] 加载超级面板配置失败:', error)
    }
  }

  /**
   * 设置变更时调用（从设置页面触发），退出后不再重启监听。
   * @param config Updated panel activation settings.
   * @returns No value.
   */
  updateConfig(config: { enabled: boolean; mouseButton: string; longPressMs: number }): void {
    if (this.disposed) return
    this.config = {
      enabled: config.enabled,
      mouseButton: config.mouseButton as SuperPanelConfig['mouseButton'],
      longPressMs: config.longPressMs,
      blockedApps: this.config.blockedApps
    }

    if (this.config.enabled) {
      this.startMonitor()
    } else {
      this.stopMonitor()
      this.hideWindow()
    }

    console.log('[SuperPanel] 超级面板配置已更新:', this.config)
  }

  /**
   * 单独更新屏蔽列表
   */
  updateBlockedApps(blockedApps: BlockedApp[]): void {
    this.config.blockedApps = blockedApps
    this.syncMouse()
    console.log('[SuperPanel] 超级面板屏蔽列表已更新:', blockedApps.length, '项')
  }

  /**
   * 判断当前窗口是否被屏蔽
   */
  private isWindowBlocked(windowInfo: { app: string; bundleId?: string }): boolean {
    if (!this.config.blockedApps || this.config.blockedApps.length === 0) {
      return false
    }

    const appName = windowInfo.app.toLowerCase()

    for (const blocked of this.config.blockedApps) {
      // macOS 优先匹配 bundleId
      if (blocked.bundleId && windowInfo.bundleId) {
        if (blocked.bundleId.toLowerCase() === windowInfo.bundleId.toLowerCase()) {
          return true
        }
      }
      // 进程名大小写不敏感匹配
      if (
        blocked.app.toLowerCase() === appName ||
        (process.platform === 'win32' && appKey(appName) && appKey(blocked.app) === appKey(appName))
      ) {
        return true
      }
    }

    return false
  }

  private enrichFileLocationWindowInfo<
    T extends { className?: string; hwnd?: number | null; path?: string; url?: string }
  >(windowInfo: T | null): T | null {
    if (process.platform !== 'win32' || !windowInfo) {
      return windowInfo
    }

    if (windowInfo.className !== 'CabinetWClass' && windowInfo.className !== 'ExploreWClass') {
      return windowInfo
    }

    if (
      typeof windowInfo.hwnd !== 'number' ||
      !Number.isFinite(windowInfo.hwnd) ||
      windowInfo.hwnd <= 0
    ) {
      return windowInfo
    }

    try {
      const folderUrl = WindowManager.getExplorerFolderPath(windowInfo.hwnd)
      if (!folderUrl) {
        return windowInfo
      }

      return {
        ...windowInfo,
        url: folderUrl,
        path: decodeFileUrlToPath(folderUrl)
      }
    } catch (error) {
      console.error('[SuperPanel] Explorer 当前目录读取异常:', error)
      return windowInfo
    }
  }

  /**
   * 启动鼠标监听
   * @returns 无返回值；后台测试不监听全局鼠标。
   */
  private startMonitor(): void {
    if (this.disposed || process.env.ZTOOLS_BACKGROUND_TEST === '1') return
    // 先停止已有的监听
    if (MouseMonitor.isMonitoring) {
      MouseMonitor.stop()
    }

    try {
      MouseMonitor.start(this.config.mouseButton, this.config.longPressMs, () => {
        return this.onMouseTrigger()
      })
      console.log(
        `[SuperPanel] 超级面板鼠标监听已启动: ${this.config.mouseButton}, ${this.config.longPressMs}ms`
      )
    } catch (error) {
      console.error('[SuperPanel] 启动超级面板鼠标监听失败:', error)
    }
  }

  /**
   * 停止鼠标监听
   */
  private stopMonitor(): void {
    if (MouseMonitor.isMonitoring) {
      MouseMonitor.stop()
      console.log('[SuperPanel] 超级面板鼠标监听已停止')
    }
  }

  // 当前剪贴板内容（在模拟复制后读取）
  private currentClipboardContent: ClipboardContent | null = null
  // 触发时的完整窗口信息
  private currentWindowInfo:
    | (FileLocationWindowInfo & {
        x?: number
        y?: number
        width?: number
        height?: number
        appPath?: string
      })
    | null = null

  /**
   * 将剪贴板管理器返回的数据转换为超级面板使用的结构
   */
  private convertLastCopiedContent(content: LastCopiedContent | null): ClipboardContent | null {
    if (!content) {
      return null
    }

    if (content.type === 'text') {
      return typeof content.data === 'string' && content.data.trim() !== ''
        ? { type: 'text', text: content.data }
        : null
    }

    if (content.type === 'image') {
      return typeof content.data === 'string' && content.data
        ? { type: 'image', image: content.data }
        : null
    }

    return Array.isArray(content.data) && content.data.length > 0
      ? { type: 'file', files: content.data }
      : null
  }

  /**
   * 鼠标触发回调，退出期间放行原生鼠标事件。
   * @returns Whether the active panel consumed the input.
   */
  private onMouseTrigger(): MouseMonitorResult {
    if (this.disposed) return { shouldBlock: false }
    try {
      // 1. 记录鼠标位置
      const cursorPoint = screen.getCursorScreenPoint()

      // 1.5. 记录触发前的窗口信息
      // 优先使用 getActiveWindow() 实时获取前台窗口（更准确），回退到缓存的窗口信息
      const cachedWindow = clipboardManager.getCurrentWindow()
      const activeWindow = WindowManager.getActiveWindow()
      const windowInfo = activeWindow ? { ...cachedWindow, ...activeWindow } : cachedWindow
      this.hotkeyGeneration++
      this.currentWindowInfo = this.enrichFileLocationWindowInfo(windowInfo ?? null)
      // Only a live foreground snapshot can authorize sending to another window.
      this.hotkeyTarget = activeWindow
        ? { hwnd: activeWindow.hwnd, pid: activeWindow.pid ?? activeWindow.processId }
        : null

      // 1.6. 检查当前窗口是否被屏蔽
      const windowToCheck = activeWindow || cachedWindow
      if (windowToCheck?.app) {
        const blockedWindow = { ...windowToCheck, app: windowToCheck.app }
        if (this.isWindowBlocked(blockedWindow)) {
          console.log('[SuperPanel] 当前窗口被屏蔽，跳过触发:', blockedWindow.app)
          return { shouldBlock: false }
        }
      }

      if (dndManager.shouldIgnoreHotkeys()) {
        console.log('[SuperPanel] 游戏模式/全屏屏蔽，跳过触发')
        return { shouldBlock: false }
      }

      // Windows 只读获取选区，不发送复制按键
      this.onMouseTriggerAsync(cursorPoint)

      return { shouldBlock: true }
    } catch (error) {
      console.error('[SuperPanel] 超级面板触发失败:', error)
      return { shouldBlock: false }
    }
  }

  private selectionGeneration = 0

  /**
   * Capture context without touching the Windows clipboard or overwriting a later gesture.
   * @param cursorPoint Pointer coordinates at gesture start.
   * @returns Completion of the trigger or cancellation.
   */
  private async onMouseTriggerAsync(cursorPoint: { x: number; y: number }): Promise<void> {
    if (this.disposed) return
    const generation = ++this.selectionGeneration
    try {
      let newContent: ClipboardContent | null
      if (process.platform === 'win32') {
        const owner = this.hotkeyTarget?.hwnd
        newContent = await readPanelSelection(owner, __dirname)
        if (owner && WindowManager.getActiveWindow()?.hwnd !== owner) return
      } else {
        const lastSequence = clipboardManager.getLastCopiedSequence()
        if (process.platform === 'darwin') ClipboardMonitor.setClipboardPollingBoost(20, 400)
        WindowManager.simulateKeyboardTap('c', process.platform === 'darwin' ? 'meta' : 'ctrl')
        newContent = this.convertLastCopiedContent(
          await clipboardManager.getLastCopiedContent(CLIPBOARD_WAIT_MS, lastSequence)
        )
      }
      if (this.disposed || generation !== this.selectionGeneration) return
      const hasNewContent = !!newContent

      // 4. 保存当前剪贴板内容
      this.currentClipboardContent = hasNewContent ? newContent : null

      // 5. 显示超级面板窗口
      this.showWindow(cursorPoint.x, cursorPoint.y)

      // 6. 根据剪贴板内容决定模式
      if (hasNewContent && newContent) {
        // 有新内容：发送搜索请求到主窗口（携带剪贴板类型和数据）
        this.requestSearch(newContent)

        // 如果是文本内容，异步请求翻译
        if (newContent.type === 'text' && newContent.text) {
          this.requestTranslation(newContent.text)
        }
      } else {
        // 无新内容：加载固定列表
        this.loadPinnedCommands()
      }
    } catch (error) {
      console.error('[SuperPanel] 超级面板触发失败:', error)
    }
  }

  /**
   * 创建可缩放面板，后台测试始终保持隐藏。
   * @param x 当前呼出位置的 DIP 横坐标。
   * @param y 当前呼出位置的 DIP 纵坐标。
   * @returns 新建的超级面板窗口。
   */
  private createWindow(x: number, y: number): BrowserWindow {
    // 新窗口，标记未就绪
    this.windowReady = false
    this.pendingMessages = []

    // 计算窗口位置（防止超出屏幕）
    const bounds = this.resolveBounds(x, y)

    const windowConfig: Electron.BrowserWindowConstructorOptions = {
      ...bounds,
      minWidth: Math.min(MIN_SUPER_PANEL_SIZE.width, bounds.width),
      minHeight: Math.min(MIN_SUPER_PANEL_SIZE.height, bounds.height),
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: true,
      maximizable: false,
      focusable: !isBackgroundTest(),
      show: false,
      hasShadow: true,
      type: 'panel',
      webPreferences: {
        preload: getPreloadPath(),
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        webSecurity: false
      }
    }

    // macOS 系统配置
    if (process.platform === 'darwin') {
      windowConfig.transparent = true
      windowConfig.vibrancy = 'fullscreen-ui'
    }
    // Windows 系统配置（不设置 transparent，让 setBackgroundMaterial 生效）
    else if (process.platform === 'win32') {
      windowConfig.backgroundColor = '#00000000'
    }

    const win = new BrowserWindow(windowConfig)

    // macOS: 不在 Dock 中显示
    if (process.platform === 'darwin') {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    }

    // 同步窗口材质（Windows）
    if (process.platform === 'win32') {
      this.applyMaterialToWindow(win)
    }

    this.applyBounds(win, bounds)

    // 加载超级面板页面（使用独立的 HTML 入口）
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/super-panel.html`)
    } else {
      win.loadFile(getRendererPath('super-panel.html'))
    }

    // 窗口加载完成后显示
    win.once('ready-to-show', () => {
      if (!this.disposed && !isBackgroundTest()) win.show()
    })

    // Only native user resizing persists size; setBounds during summon never saves position or clamping.
    win.on('will-resize', (_event, nextBounds) => {
      if (this.disposed) return
      databaseAPI.dbPut(SUPER_PANEL_SIZE_KEY, normalizeSuperPanelSize(nextBounds))
    })

    // 失去焦点时关闭
    win.on('blur', () => {
      if (this.superPanelWindow === win && !this.pickingPanelAsset) this.hideWindow()
    })

    // 窗口关闭时清理引用
    win.on('closed', () => {
      if (this.superPanelWindow !== win) return
      this.wheelOptions = undefined
      this.superPanelWindow = null
      this.windowReady = false
      this.pendingMessages = []
    })

    return win
  }

  /**
   * Resolve the saved size against the current cursor display, never a saved position.
   * @param x Cursor DIP horizontal coordinate.
   * @param y Cursor DIP vertical coordinate.
   * @returns A rectangle contained in the nearest display work area.
   */
  private resolveBounds(x: number, y: number): Electron.Rectangle {
    const { workArea } = screen.getDisplayNearestPoint({ x, y })
    return resolveSuperPanelBounds({ x, y }, databaseAPI.dbGet(SUPER_PANEL_SIZE_KEY), workArea)
  }

  /**
   * Apply DIP bounds and correct native frame rounding before final work-area clamping.
   * @param win Panel being positioned, without showing or focusing it.
   * @param bounds Desired outer bounds on the current display.
   * @returns Nothing; native frame differences never change the persisted preferred size.
   */
  private applyBounds(win: BrowserWindow, bounds: Electron.Rectangle): void {
    let requested = { ...bounds }
    for (let attempt = 0; attempt < 3; attempt++) {
      win.setBounds(requested)
      const actual = win.getBounds()
      if ((['x', 'y', 'width', 'height'] as const).every((key) => actual[key] === bounds[key]))
        break
      // Measure native frame rounding, including on displays with fractional scaling.
      // Avoid setPosition: on Windows it can reintroduce width drift after correction.
      const widthError = actual.width - bounds.width
      const heightError = actual.height - bounds.height
      win.setMinimumSize(
        Math.max(1, Math.min(MIN_SUPER_PANEL_SIZE.width, bounds.width) - Math.max(0, widthError)),
        Math.max(1, Math.min(MIN_SUPER_PANEL_SIZE.height, bounds.height) - Math.max(0, heightError))
      )
      requested = {
        x: requested.x + bounds.x - actual.x,
        y: requested.y + bounds.y - actual.y,
        width: Math.max(1, requested.width - widthError),
        height: Math.max(1, requested.height - heightError)
      }
    }
  }

  /**
   * Prepare the panel without activating it, sharing normal and isolated test layout logic.
   * @param x Summon DIP horizontal coordinate.
   * @param y Summon DIP vertical coordinate.
   * @returns The hidden or existing panel window.
   */
  private prepareWindow(x: number, y: number): BrowserWindow {
    if (!this.superPanelWindow || this.superPanelWindow.isDestroyed()) {
      this.superPanelWindow = this.createWindow(x, y)
    } else {
      const bounds = this.resolveBounds(x, y)
      this.superPanelWindow.setMinimumSize(
        Math.min(MIN_SUPER_PANEL_SIZE.width, bounds.width),
        Math.min(MIN_SUPER_PANEL_SIZE.height, bounds.height)
      )
      this.applyBounds(this.superPanelWindow, bounds)
    }
    return this.superPanelWindow
  }

  /**
   * Show the panel at the current summon point with the user's preferred dimensions.
   * @param x Summon DIP horizontal coordinate.
   * @param y Summon DIP vertical coordinate.
   * @returns Nothing; background mode does not show or activate windows.
   */
  private showWindow(x: number, y: number): void {
    if (this.disposed || isBackgroundTest()) return
    const win = this.prepareWindow(x, y)
    if (!win.webContents.isLoading()) {
      win.show()
      win.focus()
    }
  }

  /**
   * 从数据库读取材质设置并应用到指定窗口
   */
  private applyMaterialToWindow(win: BrowserWindow): void {
    try {
      const settings = databaseAPI.dbGet('settings-general')
      const material = settings?.windowMaterial || getDefaultWindowMaterial()
      applyWindowMaterial(win, material)
      // 通知超级面板渲染进程更新样式
      win.webContents.send('update-window-material', material)
    } catch (error) {
      console.error('[SuperPanel] 应用窗口材质失败:', error)
    }
  }

  /**
   * 更新超级面板窗口材质（由 windowManager 广播时调用）
   */
  updateWindowMaterial(material: 'mica' | 'acrylic' | 'none'): void {
    if (!this.superPanelWindow || this.superPanelWindow.isDestroyed()) return
    applyWindowMaterial(this.superPanelWindow, material)
    this.superPanelWindow.webContents.send('update-window-material', material)
  }

  /**
   * 向超级面板窗口广播消息（公共方法，供外部模块调用）
   */
  broadcastToSuperPanel(channel: string, data: any): void {
    if (this.superPanelWindow && !this.superPanelWindow.isDestroyed()) {
      this.superPanelWindow.webContents.send(channel, data)
    }
  }

  /**
   * 隐藏普通面板。未保存的轮盘编辑页不复用，防止下一次显示旧合成帧。
   * @returns 无返回值
   */
  hideWindow(): void {
    const win = this.superPanelWindow
    if (!win || win.isDestroyed()) return
    if (this.wheelOptions) {
      // 先撤销草稿和窗口归属，避免销毁触发的 blur 递归关闭新窗口。
      this.wheelOptions = undefined
      this.superPanelWindow = null
      this.windowReady = false
      this.pendingMessages = []
      win.destroy()
      return
    }
    win.hide()
  }

  /**
   * 请求主窗口执行搜索（携带剪贴板内容类型和数据）
   */
  private requestSearch(content: ClipboardContent): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      return
    }

    // 搜索文本：文本类型直接使用，文件/图片类型传空字符串（依赖匹配指令）
    const searchText = content.type === 'text' ? content.text || '' : ''
    this.mainWindow.webContents.send('super-panel-search', {
      text: searchText,
      clipboardContent: content
    })
  }

  /**
   * 请求翻译选中的文本，退出后不再发布迟到结果。
   * @param text Selected text to translate.
   * @returns Completion of the request, without publishing after disposal.
   * 经 providerManager 按用户默认翻译提供商分发（内置 Bergamot 或插件翻译 provider）。
   */
  private async requestTranslation(text: string): Promise<void> {
    if (this.disposed) return
    try {
      const result = await providerManager.invoke('translation', { text })
      if (this.disposed) return
      if (result?.text) {
        this.sendToSuperPanel('super-panel-translation', {
          text: result.text,
          sourceText: text
        })
      }
    } catch (error) {
      // 没有可用的翻译提供商属于正常情形（用户未启用），静默处理
      console.error('[SuperPanel] 翻译请求失败:', error)
    }
  }

  /**
   * Send the complete editable layout and a separate visibility mask for disabled plugins.
   * @param openFolderId Folder to reopen after adding a shortcut.
   * @returns No value.
   */
  private loadPinnedCommands(openFolderId?: string): void {
    try {
      // 从数据库读取超级面板固定列表
      let pinnedCommands = databaseAPI.dbGet('super-panel-pinned')

      if (!pinnedCommands || !Array.isArray(pinnedCommands)) {
        pinnedCommands = []
      }

      const layout = normalizePanelFolders<PanelEntry>(pinnedCommands)
      // Give legacy folders persistent IDs before accepting additions to them.
      const missingIds = layout.filter((item: any) => item?.isFolder && !item.id)
      for (const folder of missingIds as any[]) folder.id = randomUUID()
      if (layout !== pinnedCommands || missingIds.length)
        databaseAPI.dbPut('super-panel-pinned', layout)

      // Resolve against the current index after normalization so stale paths never replace custom icons.
      const indexed = databaseAPI.dbGet('cached-commands')
      const display = resolvePanelIcons(
        layout,
        Array.isArray(indexed) ? indexed : [],
        app.getPath('userData')
      )
      this.sendToSuperPanel('super-panel-data', {
        type: 'pinned',
        commands: display,
        openFolderId,
        disabledPluginPaths: [...pluginsAPI.getDisabledPluginSet()],
        windowInfo: this.currentWindowInfo
      })
    } catch (error) {
      console.error('[SuperPanel] 加载超级面板固定列表失败:', error)
      this.sendToSuperPanel('super-panel-data', {
        type: 'pinned',
        commands: [],
        windowInfo: this.currentWindowInfo
      })
    }
  }

  /**
   * 发送数据到超级面板窗口（窗口未就绪时缓存消息，退出后丢弃）。
   * @param channel Renderer event channel.
   * @param data Event payload.
   * @returns No value.
   */
  private sendToSuperPanel(channel: string, data: any): void {
    if (this.disposed) return
    if (this.superPanelWindow && !this.superPanelWindow.isDestroyed() && this.windowReady) {
      this.superPanelWindow.webContents.send(channel, data)
    } else {
      this.pendingMessages.push({ channel, data })
    }
  }

  /**
   * 注册超级面板相关 IPC 处理器。
   * @returns 无返回值。
   */
  private setupIPC(): void {
    // Accept only a live wheel click. The overlay never supplies a shortcut or executable.
    this.onIPC('super-panel:wheel-click', (event, id: number, x: number, y: number) => {
      const s = this.wheelSession
      if (
        !s?.retained ||
        id !== s.id ||
        event.sender !== this.wheel?.webContents ||
        !Number.isFinite(x) ||
        !Number.isFinite(y)
      )
        return
      const hit = wheelHit(s, { x: s.origin.x + x, y: s.origin.y + y })
      if (hit === null) {
        this.cancelWheel()
        return
      }
      s.lastPoint = { x: s.origin.x + x, y: s.origin.y + y }
      if (hit === -1 && s.parent) {
        s.pages = s.parent.pages
        s.page = s.parent.page
        s.parent = undefined
        s.group = undefined
        this.paintPage()
        return
      }
      if (hit >= 0 && s.slots[hit]) this.finishWheel(hit)
    })
    // Test-only main-process entry: no preload API, mouse hooks, focus or visible window.
    if (isBackgroundTest() && process.env.ZTOOLS_E2E === '1') {
      this.onIPC('super-panel:test-wheel', (_event, edge) => {
        if (edge.kind === 'prepare') this.prepareWheel()
        else if (edge.kind === 'move') this.moveWheel(edge)
        else this.wheelInput(edge)
      })
      this.onIPC('super-panel:test-prepare', (_event, point: { x: number; y: number }) => {
        if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return
        this.prepareWindow(Math.round(point.x), Math.round(point.y))
      })
    }

    // 主窗口返回搜索结果（携带剪贴板内容）
    this.onIPC(
      'super-panel-search-result',
      (_event, data: { results: any[]; clipboardContent?: ClipboardContent }) => {
        this.sendToSuperPanel('super-panel-data', {
          type: 'search',
          results: data.results,
          clipboardContent: data.clipboardContent,
          windowInfo: this.currentWindowInfo
        })
      }
    )

    // Only the regular panel may assign entries. The overlay cannot request an arbitrary command.
    this.handleIPC(
      'super-panel:wheel',
      async (
        event,
        request?: {
          profile?: string
          reset?: boolean
          selection?: number[]
          prefs?: unknown
          draft?: PanelDraft
          index?: number
          discard?: boolean
        }
      ) => {
        if (event.sender !== this.superPanelWindow?.webContents) return null
        if (!request || typeof request.profile === 'string') {
          const key = appKey(request?.profile)
          if (request?.profile && !key) return null
          const profiles = wheelProfiles(databaseAPI.dbGet(profileKey))
          if (request?.reset) {
            if (!key || this.editingProfile !== key || !profiles[key]) return null
            delete profiles[key]
            if (!databaseAPI.dbPut(profileKey, profiles)?.ok) return null
          }
          this.editingProfile = request?.reset ? '' : key
          const { slots, choices } = this.wheelData(this.editingProfile)
          // Store action objects in the main process. Swapping, clearing and importing only send indices.
          this.wheelOptions = [...slots, ...choices]
          // Resolve both lists together so choices and slots share refreshed artwork and fallbacks.
          const display = this.resolveWheelIcons(this.wheelOptions)
          return {
            profile: this.editingProfile,
            profiles: Object.keys(profiles).sort(),
            active: appKey(this.currentWindowInfo?.app),
            slots: display.slice(0, slots.length),
            choices: display.slice(slots.length),
            prefs: wheelSettings(databaseAPI.dbGet(wheelSettingsKey))
          }
        }
        if (request.discard === true) {
          this.wheelOptions = undefined
          return true
        }
        const options = this.wheelOptions
        if (!options) return null
        if (request.draft) {
          try {
            const draft = request.draft
            const original = options[request.index ?? -1]
            if (draft.original && !original) return null
            const created =
              draft.original && draft.kind !== 'hotkey'
                ? undefined
                : await preparePanelShortcut(draft)
            if (this.wheelOptions !== options || this.disposed) return null
            const [item] = applyPanelShortcut(
              draft.original && original ? [original] : [],
              draft,
              created
            )
            const index = options.push(item) - 1
            return { success: true, index, item: this.resolveWheelIcons(options)[index] }
          } catch (e) {
            return { success: false, error: e instanceof Error ? e.message : '无法添加快捷方式' }
          }
        }
        const ids = request.selection
        if (
          !Array.isArray(ids) ||
          !validPageSize(ids.length) ||
          !ids.every((n) => Number.isInteger(n) && n >= -1 && n < options.length)
        )
          return null
        const previous = databaseAPI.dbGet(wheelSettingsKey)
        const prefs = wheelSettings(request.prefs as Parameters<typeof wheelSettings>[0])
        if (!databaseAPI.dbPut(wheelSettingsKey, prefs)?.ok) return null
        try {
          const slots = ids.map((n) => {
            const item = options[n]
            return item?.isFolder
              ? { name: item.name, path: item.path, id: item.id, isFolder: true }
              : (item ?? null)
          })
          const profile = this.editingProfile
          const saved = profile
            ? databaseAPI.dbPut(profileKey, {
                ...wheelProfiles(databaseAPI.dbGet(profileKey)),
                [profile]: slots
              })
            : databaseAPI.dbPut(wheelKey, slots)
          if (!saved?.ok) throw new Error('轮盘保存失败')
        } catch {
          databaseAPI.dbPut(wheelSettingsKey, wheelSettings(previous))
          return null
        }
        this.syncMouse()
        this.wheelOptions = undefined
        return true
      }
    )
    // 超级面板启动指令 → 转发给主渲染进程处理
    this.handleIPC('super-panel:launch', async (_event, command: any) => {
      try {
        if (command.type === 'panel-hotkey') {
          // Occlusion tracking can mark a focused Windows panel invisible during a click.
          // Check the sender, active panel and saved action instead. Never inject in E2E.
          const panel = this.superPanelWindow
          if (
            process.platform !== 'win32' ||
            isBackgroundTest() ||
            !panel ||
            panel.isDestroyed() ||
            panel.webContents !== _event.sender ||
            !panel.isFocused() ||
            panel.isMinimized()
          )
            return { success: false, error: '当前无法发送快捷键' }
          // Reject a delayed send if the panel has already been reopened.
          const generation = ++this.hotkeyGeneration
          let hiddenForDispatch = false
          const success = await sendPanelHotkey(
            command.path,
            databaseAPI.dbGet('super-panel-pinned'),
            this.hotkeyTarget,
            {
              hide: () => {
                hiddenForDispatch = true
                this.hideWindow()
              },
              panelHandle: panel.getNativeWindowHandle().readUInt32LE(0),
              cancelled: () =>
                this.disposed || panel.isDestroyed() || generation !== this.hotkeyGeneration,
              restoreLocal: (hwnd) => {
                const owner = BrowserWindow.getAllWindows().find(
                  (win) =>
                    win !== panel &&
                    !win.isDestroyed() &&
                    win.getNativeWindowHandle().readUInt32LE(0) === hwnd
                )
                if (owner && !owner.isMinimized()) owner.focus()
              },
              active: () => WindowManager.getActiveWindow(),
              tap: (key, ...mods) =>
                !this.disposed &&
                !panel.isDestroyed() &&
                generation === this.hotkeyGeneration &&
                (hiddenForDispatch || panel.isFocused()) &&
                WindowManager.simulateKeyboardTap(key, ...mods)
            }
          )
          if (
            !success &&
            !this.disposed &&
            !panel.isDestroyed() &&
            generation === this.hotkeyGeneration &&
            hiddenForDispatch &&
            Notification.isSupported()
          )
            new Notification({
              title: '超级面板',
              body: '未能发送快捷键，请回到目标窗口重试'
            }).show()
          return { success, error: success ? undefined : '未能发送快捷键' }
        }
        return await this.launchPanelCommand(
          command,
          this.currentWindowInfo,
          this.currentClipboardContent
        )
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : '快捷键执行失败' }
      }
    })
    this.setupRemainingIPC()
  }

  /**
   * Launch an existing panel command from either interface with the original target.
   * @param command Selected action.
   * @param target Previous window.
   * @param content Explicit panel payload, always null for wheel gestures.
   * @returns Result for the calling interface.
   */
  private async launchPanelCommand(
    command: any,
    target: FileLocationWindowInfo | null,
    content: ClipboardContent | null
  ) {
    try {
      if (command.type === 'panel-file' || command.type === 'panel-folder') {
        const error = await shell.openPath(command.path)
        if (error) return { success: false, error: '无法打开，请检查目标是否存在' }
        this.hideWindow()
        return { success: true }
      }
      // Only hand validated web addresses to the default browser.
      if (command.type === 'panel-website') {
        const url = parsePanelWebsite(command.path)
        if (!url) return { success: false, error: '网页地址无效' }
        try {
          await shell.openExternal(url.href)
        } catch {
          return { success: false, error: '无法打开默认浏览器' }
        }
        this.hideWindow()
        return { success: true }
      }
      // 隐藏超级面板
      this.hideWindow()

      // direct 类型（系统应用/系统设置）直接在主进程启动，不唤出主窗口
      if (command.type === 'direct') {
        await launchApp(command.path)
        return { success: true }
      }

      if (!this.mainWindow || this.mainWindow.isDestroyed()) {
        return { success: false, error: '主窗口不可用' }
      }

      // 在主窗口显示前读取 mainHide，避免匹配到隐藏型 feature 时出现搜索窗口闪烁。
      const shouldKeepMainWindowHidden =
        command.type === 'plugin' &&
        typeof command.path === 'string' &&
        typeof command.featureCode === 'string' &&
        shouldKeepMainWindowHiddenForLaunch(
          'super-panel',
          this.pluginManager?.shouldKeepMainWindowHidden(command.path, command.featureCode) === true
        )

      // 先显示主窗口，确保普通插件命令的渲染进程能正常处理启动指令。
      if (target) {
        windowManager.setPreviousActiveWindow(target)
      }
      if (!isBackgroundTest() && !shouldKeepMainWindowHidden) {
        this.mainWindow.show()
      }

      // 转发给主渲染进程，由 handleSelectApp 统一处理
      // 携带剪贴板内容作为 payload 来源
      this.mainWindow.webContents.send('super-panel-launch', {
        command,
        launchSource: 'super-panel',
        clipboardContent: content,
        windowInfo: command.windowInfo || target
      })

      return { success: true }
    } catch (error) {
      console.error('[SuperPanel] 超级面板启动指令失败:', error)
      return {
        success: false,
        error: error instanceof Error ? error.message : '未知错误'
      }
    }
  }

  /**
   * Register the layout and search handlers with the same lifecycle guard.
   * @returns Nothing.
   */
  private setupRemainingIPC(): void {
    // 超级面板窗口准备好接收数据
    this.onIPC('super-panel:ready', (event) => {
      if (event.sender !== this.superPanelWindow?.webContents) return
      this.windowReady = true
      // 发送所有缓存的消息
      for (const msg of this.pendingMessages) {
        if (this.superPanelWindow && !this.superPanelWindow.isDestroyed()) {
          this.superPanelWindow.webContents.send(msg.channel, msg.data)
        }
      }
      this.pendingMessages = []
    })

    // 超级面板请求加载固定列表（从搜索模式切换回固定模式）
    this.onIPC('super-panel:show-pinned', () => {
      this.loadPinnedCommands()
    })

    // 超级面板头像点击：隐藏超级面板，显示主搜索窗口
    this.onIPC('super-panel:show-main-window', () => {
      this.hideWindow()
      // 将超级面板触发前的窗口信息设置到主窗口管理器，
      // 否则 showWindow() 会获取到超级面板自身作为 previousActiveWindow
      if (this.currentWindowInfo) {
        windowManager.setPreviousActiveWindow(this.currentWindowInfo)
      }
      windowManager.showWindow()
    })

    // 更新超级面板固定列表顺序
    this.handleIPC('super-panel:update-pinned-order', (_event, commands: any[]) => {
      try {
        databaseAPI.dbPut('super-panel-pinned', normalizePanelFolders(commands))
        this.mainWindow?.webContents.send('super-panel-pinned-changed')
        return { success: true }
      } catch (error) {
        console.error('[SuperPanel] 更新超级面板固定列表顺序失败:', error)
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    })

    // 取消固定命令
    this.handleIPC('super-panel:unpin-command', (_event, path: string, featureCode?: string) => {
      try {
        console.log('[SuperPanel] 收到取消固定请求:', { path, featureCode })
        let pinnedCommands = databaseAPI.dbGet('super-panel-pinned')
        if (!Array.isArray(pinnedCommands)) {
          pinnedCommands = []
        }

        // 递归处理文件夹内部的指令
        pinnedCommands = filterSuperPanelPinnedCommands(pinnedCommands, {
          path,
          featureCode
        }).items

        console.log('[SuperPanel] 更新后的固定列表:', pinnedCommands.length, '项')
        databaseAPI.dbPut('super-panel-pinned', pinnedCommands)

        // 重新加载固定列表
        this.loadPinnedCommands()
        console.log('[SuperPanel] 已重新加载固定列表')

        this.mainWindow?.webContents.send('super-panel-pinned-changed')

        return { success: true }
      } catch (error) {
        console.error('[SuperPanel] 取消固定失败:', error)
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    })

    this.handleIPC('super-panel:pick-asset', async (event, kind: string) => {
      const owner = this.superPanelWindow
      if (
        !owner ||
        owner.isDestroyed() ||
        owner.webContents !== event.sender ||
        this.pickingPanelAsset
      )
        return { error: '当前无法选择文件' }
      // A native picker takes focus from its parent for the lifetime of the dialog.
      this.pickingPanelAsset = true
      try {
        return { value: await pickPanelAsset(owner, kind) }
      } catch (error) {
        return { error: error instanceof Error ? error.message : '选择失败' }
      } finally {
        this.pickingPanelAsset = false
      }
    })

    // 固定命令到超级面板
    this.handleIPC('super-panel:pin-command', async (_event, command: any) => {
      try {
        if (command.panelEditor || command.type === 'panel-website') {
          const draft: PanelDraft = command.panelEditor ? command : { ...command, kind: 'website' }
          const created =
            draft.original && draft.kind !== 'hotkey'
              ? undefined
              : await preparePanelShortcut(draft)
          // Read after async filesystem access so simultaneous updates see the latest layout.
          const layout = databaseAPI.dbGet('super-panel-pinned') ?? []
          const next = applyPanelShortcut(layout, draft, created)
          const saved = databaseAPI.dbPut('super-panel-pinned', normalizePanelFolders(next))
          if (!saved?.ok) return { success: false, error: '保存失败，请重试' }
          this.loadPinnedCommands(draft.folderId)
          this.mainWindow?.webContents.send('super-panel-pinned-changed')
          return { success: true }
        }
        let pinnedCommands = databaseAPI.dbGet('super-panel-pinned')
        if (!Array.isArray(pinnedCommands)) {
          pinnedCommands = []
        }

        // 检查是否已存在（避免重复添加）
        const exists = pinnedCommands.some((cmd: any) => {
          if (command.featureCode) {
            return cmd.path === command.path && cmd.featureCode === command.featureCode
          }
          return cmd.path === command.path && cmd.name === command.name
        })

        if (!exists) {
          pinnedCommands.push({
            name: command.name,
            path: command.path || '',
            icon: command.icon || '',
            type: command.type,
            featureCode: command.featureCode || '',
            pluginName: command.pluginName || '',
            pluginExplain: command.pluginExplain || '',
            cmdType: command.cmdType || 'text'
          })
          databaseAPI.dbPut('super-panel-pinned', pinnedCommands)
          this.loadPinnedCommands()
          this.mainWindow?.webContents.send('super-panel-pinned-changed')
        }

        return { success: true }
      } catch (error) {
        console.error('[SuperPanel] 固定到超级面板失败:', error)
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    })

    // 获取超级面板固定列表
    this.handleIPC('super-panel:get-pinned', () => {
      try {
        const pinnedCommands = databaseAPI.dbGet('super-panel-pinned')
        if (!Array.isArray(pinnedCommands)) return []

        const flattened: any[] = []
        for (const cmd of pinnedCommands) {
          if (cmd.isFolder && Array.isArray(cmd.items)) {
            flattened.push(...cmd.items)
          } else {
            flattened.push(cmd)
          }
        }
        return flattened
      } catch {
        return []
      }
    })

    // 超级面板添加当前窗口到屏蔽列表
    this.handleIPC('super-panel:add-blocked-app', async () => {
      try {
        if (!this.currentWindowInfo?.app) {
          return { success: false, error: '无法获取当前窗口信息' }
        }

        const appName = this.currentWindowInfo.app

        // 去重检查（app 名称忽略大小写）
        const alreadyBlocked = this.config.blockedApps.some(
          (b) => b.app.toLowerCase() === appName.toLowerCase()
        )
        if (alreadyBlocked) {
          this.hideWindow()
          return { success: true, app: appName.replace(/\.(exe|app)$/i, '') }
        }

        // 生成 label（去掉 .exe / .app 后缀）
        const label = appName.replace(/\.(exe|app)$/i, '')

        // 构造 BlockedApp 对象
        const blockedApp: BlockedApp = {
          app: appName,
          bundleId: this.currentWindowInfo.bundleId,
          label
        }

        // 添加到内存中的屏蔽列表
        this.config.blockedApps.push(blockedApp)
        this.syncMouse()

        // 持久化到数据库
        const data = databaseAPI.dbGet('settings-general') || {}
        data.superPanelBlockedApps = this.config.blockedApps
        databaseAPI.dbPut('settings-general', data)

        // 隐藏超级面板窗口
        this.hideWindow()

        console.log('[SuperPanel] 已将应用添加到屏蔽列表:', label)
        return { success: true, app: label }
      } catch (error) {
        console.error('[SuperPanel] 添加屏蔽应用失败:', error)
        return {
          success: false,
          error: error instanceof Error ? error.message : '未知错误'
        }
      }
    })

    // 超级面板文件位置快捷跳转
    this.handleIPC('super-panel:get-file-location-windows', async () => {
      if (process.platform !== 'win32' && process.platform !== 'darwin') {
        return []
      }

      try {
        const windows = WindowManager.getAllExplorerWindows()
        console.log('[SuperPanel] 获取文件位置窗口成功:', {
          platform: process.platform,
          count: windows.length
        })
        return windows
      } catch (error) {
        console.error('[SuperPanel] 获取文件位置窗口失败:', error)
        return []
      }
    })

    this.handleIPC('super-panel:is-file-location-window', async (_event, hwnd: number) => {
      if (
        process.platform !== 'win32' ||
        typeof hwnd !== 'number' ||
        !Number.isFinite(hwnd) ||
        hwnd <= 0
      ) {
        return { supported: false, isFileLocation: false }
      }

      try {
        return {
          supported: true,
          isFileLocation: WindowManager.isFileLocationWindow(hwnd)
        }
      } catch (error) {
        console.error('[SuperPanel] 判断文件位置窗口失败:', error)
        return { supported: false, isFileLocation: false }
      }
    })

    this.handleIPC(
      'super-panel:set-file-location-address-bar',
      async (_event, target: number | string | FileLocationWindowInfo, address: string) => {
        if (
          (process.platform !== 'win32' && process.platform !== 'darwin') ||
          !target ||
          !address
        ) {
          return false
        }

        try {
          const success = WindowManager.setAddressBar(target, address)
          console.log('[SuperPanel] 设置文件位置地址栏结果:', {
            platform: process.platform,
            target,
            address,
            success
          })
          return success
        } catch (error) {
          console.error('[SuperPanel] 设置文件位置地址栏失败:', error)
          return false
        }
      }
    )

    // 超级面板请求窗口匹配搜索 → 转发给主渲染进程
    this.handleIPC(
      'super-panel:search-window-commands',
      (
        _event,
        windowInfo: {
          app?: string
          title?: string
          className?: string
          hwnd?: number
          bundleId?: string
          pid?: number
          path?: string
          url?: string
        }
      ) => {
        // 设置触发前的窗口信息到主窗口管理器
        if (this.currentWindowInfo) {
          windowManager.setPreviousActiveWindow(this.currentWindowInfo)
        }
        if (!this.mainWindow || this.mainWindow.isDestroyed()) {
          this.sendToSuperPanel('super-panel-window-commands-data', { results: [] })
          return
        }
        const requestId = ++this.windowCommandRequestId
        this.activeWindowCommandRequestId = requestId
        this.mainWindow.webContents.send('super-panel-search-window-commands', {
          requestId,
          windowInfo
        })
      }
    )

    // 主渲染进程返回窗口匹配结果 → 转发到超级面板
    this.onIPC(
      'super-panel-window-commands-result',
      (_event, data: { requestId?: number; results: any[] }) => {
        if (data.requestId !== this.activeWindowCommandRequestId) {
          return
        }
        this.sendToSuperPanel('super-panel-window-commands-data', data)
      }
    )
  }
}

export default new SuperPanelManager()
