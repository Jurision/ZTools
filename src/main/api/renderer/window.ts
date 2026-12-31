import { ipcMain, screen } from 'electron'
import { WINDOW_WIDTH } from '../../common/constants.js'
import windowManager from '../../managers/windowManager.js'

// 窗口材质类型
type WindowMaterial = 'mica' | 'acrylic' | 'none'

/**
 * 窗口管理API - 主程序专用
 */
export class WindowAPI {
  private boundWindow: Electron.BrowserWindow | null = null
  private moveTimeout?: NodeJS.Timeout
  private detachDisplay?: () => void
  private requestedHeight?: number

  /**
   * 原生对象可能已销毁，closed 通知和渲染进程消息仍在排队。
   * @returns 仅返回仍有效的主窗口。
   */
  private get mainWindow(): Electron.BrowserWindow | null {
    const win = this.boundWindow
    return win && !win.isDestroyed() ? win : null
  }

  /**
   * 退出或窗口关闭后停止处理延迟的位置和尺寸消息。
   * @returns 无返回值。
   */
  public cleanup(): void {
    clearTimeout(this.moveTimeout)
    this.moveTimeout = undefined
    this.detachDisplay?.()
    this.detachDisplay = undefined
    this.requestedHeight = undefined
    this.lockedSize = null
    this.boundWindow = null
  }

  private lockedSize: { width: number; height: number } | null = null

  public init(mainWindow: Electron.BrowserWindow): void {
    this.cleanup()
    this.boundWindow = mainWindow
    mainWindow.once('closed', () => {
      if (this.boundWindow === mainWindow) this.cleanup()
    })
    this.setupIPC()
    this.setupWindowEvents()
  }

  /**
   * 注册主窗口控制和状态查询 IPC。
   * @returns 无返回值
   */
  private setupIPC(): void {
    // 主程序窗口控制集中注册，不承载插件页面就绪协议。
    ipcMain.on('hide-window', () => this.hideWindow())
    ipcMain.on('resize-window', (_event, height: number) => this.resizeWindow(height))
    ipcMain.on('update-launch-context', (_event, context: any) => this.updateLaunchContext(context))
    ipcMain.handle('get-window-position', () => this.getWindowPosition())
    ipcMain.handle('get-window-material', () => this.getWindowMaterial())
    ipcMain.on('set-window-position', (_event, x: number, y: number) =>
      this.setWindowPosition(x, y)
    )
    // 拖动控制：锁定/解锁窗口尺寸
    ipcMain.on('set-window-size-lock', (_event, lock: boolean) => {
      if (!this.mainWindow) return

      if (lock) {
        // 锁定：记录当前尺寸（宽度使用固定常量，避免多显示器 DPI 缩放导致尺寸漂移）
        const [, height] = this.mainWindow.getSize()
        this.lockedSize = { width: WINDOW_WIDTH, height }
      } else {
        // 解锁：验证并恢复尺寸（用 setBounds 保留位置，避免 Windows 下 x 轴偏移）
        if (this.lockedSize) {
          const [currentX, currentY] = this.mainWindow.getPosition()
          // Fit in DIP only after the destination display is known.
          const [width, height] = this.mainWindow.getSize()
          const area = screen.getDisplayMatching(this.mainWindow.getBounds()).workArea
          const size = this.lockedSize
          this.lockedSize = null
          const nextWidth = Math.min(size.width, area.width)
          const nextHeight = Math.min(size.height, area.height)
          const x = Math.max(area.x, Math.min(currentX, area.x + area.width - nextWidth))
          const y = Math.max(area.y, Math.min(currentY, area.y + area.height - nextHeight))
          if (x !== currentX || y !== currentY || width !== nextWidth || height !== nextHeight) {
            this.mainWindow.setBounds({
              x,
              y,
              width: nextWidth,
              height: nextHeight
            })
          }
          this.lockedSize = null
        }
      }
    })
    ipcMain.on('set-window-opacity', (_event, opacity: number) => this.setWindowOpacity(opacity))
    ipcMain.handle('set-tray-icon-visible', (_event, visible: boolean) =>
      this.setTrayIconVisible(visible)
    )
    ipcMain.on('open-settings', () => this.openSettings())
    ipcMain.on('open-translation-settings', (event) => {
      if (event.sender.id === this.mainWindow?.webContents.id)
        void windowManager.showSettings('translation')
    })
  }

  private setupWindowEvents(): void {
    const win = this.mainWindow
    // A lost mouse-up must not leak drag constraints into the next invocation.
    if (win) {
      const unlock = () => {
        if (win === this.mainWindow) this.lockedSize = null
      }
      const fit = () => {
        if (win !== this.mainWindow || this.lockedSize || !win.isVisible?.()) return
        const b = win.getBounds()
        const a = screen.getDisplayMatching(b).workArea
        const width = Math.min(a.width, WINDOW_WIDTH),
          height = Math.min(a.height, this.requestedHeight ?? b.height)
        const x = Math.min(a.x + a.width - width, Math.max(a.x, b.x))
        const y = Math.min(a.y + a.height - height, Math.max(a.y, b.y))
        if (x !== b.x || y !== b.y || width !== b.width || height !== b.height)
          win.setBounds({ x, y, width, height })
      }
      win.on('hide', unlock)
      win.on('show', unlock)
      ;(win as NodeJS.EventEmitter).on('ztools-placement-reset', unlock)
      win.on('moved', fit)
      const changed = () => {
        unlock()
        fit()
      }
      screen.on?.('display-removed', changed)
      screen.on?.('display-metrics-changed', fit)
      this.detachDisplay = () => {
        screen.off?.('display-removed', changed)
        screen.off?.('display-metrics-changed', fit)
        win.off?.('moved', fit)
        win.off?.('hide', unlock)
        win.off?.('show', unlock)
        ;(win as NodeJS.EventEmitter).off?.('ztools-placement-reset', unlock)
      }
    }
    win?.on('blur', () => {
      if (win === this.mainWindow) this.lockedSize = null
    })
    win?.on('move', () => {
      if (win !== this.mainWindow) return
      clearTimeout(this.moveTimeout)
      this.moveTimeout = setTimeout(() => {
        if (win === this.mainWindow) {
          const [x, y] = win.getPosition()
          const displayId = windowManager.getCurrentDisplayId()
          if (displayId !== null) {
            windowManager.saveWindowPosition(displayId, x, y)
          }
        }
      }, 500)
    })
  }

  private hideWindow(isRestorePreWindow: boolean = true): void {
    windowManager.hideWindow(isRestorePreWindow)
  }

  /**
   * 调整主窗口高度，并按当前顶部栏密度和屏幕工作区约束结果。
   * @param height 目标窗口高度，单位为像素。
   * @returns 无返回值。
   */
  public resizeWindow(height: number): void {
    const win = this.mainWindow
    if (win) {
      // 使用固定宽度常量，避免多显示器 DPI 缩放导致 getSize() 返回被缩放的值
      const width = WINDOW_WIDTH
      // 限制高度范围：最小为当前顶部栏高度，最大不超过当前屏幕可用高度。
      const display = screen.getDisplayMatching(win.getBounds())
      const maxHeight = display.workAreaSize.height
      const minHeight = windowManager.getMainWindowHeaderHeight()
      if (!Number.isFinite(height)) return
      this.requestedHeight = Math.max(minHeight, height)
      const newHeight = Math.max(minHeight, Math.min(height, maxHeight))

      if (win !== this.mainWindow) return
      win.setBounds({
        width: Math.min(width, display.workAreaSize.width ?? width),
        height: newHeight
      })

      // 如果当前处于锁定状态，更新锁定的尺寸
      if (this.lockedSize) {
        this.lockedSize = { width, height: Math.max(minHeight, height) }
        console.log('[WindowAPI] 更新锁定尺寸:', this.lockedSize)
      }
    }
  }

  public getWindowPosition(): { x: number; y: number } {
    if (this.mainWindow) {
      const [x, y] = this.mainWindow.getPosition()
      return { x, y }
    }
    return { x: 0, y: 0 }
  }

  public setWindowPosition(x: number, y: number): void {
    if (this.mainWindow && this.lockedSize) {
      // 拖动时强制保持锁定的尺寸
      this.mainWindow.setBounds({
        x: Math.round(x),
        y: Math.round(y),
        width: this.lockedSize.width,
        height: this.lockedSize.height
      })
    } else if (this.mainWindow) {
      this.mainWindow.setPosition(x, y)
    }
  }

  public setWindowOpacity(opacity: number): void {
    if (this.mainWindow) {
      const clampedOpacity = Math.max(0.3, Math.min(1, opacity))
      this.mainWindow.setOpacity(clampedOpacity)
      console.log('[WindowAPI] 设置窗口不透明度:', clampedOpacity)
    }
  }

  public setTrayIconVisible(visible: boolean): void {
    windowManager.setTrayIconVisible(visible)
    console.log('[WindowAPI] 设置托盘图标可见性:', visible)
  }

  public setWindowMaterial(material: WindowMaterial): { success: boolean } {
    const result = windowManager.setWindowMaterial(material)
    console.log('[WindowAPI] 设置窗口材质:', material, '结果:', result)
    return result
  }

  public async getWindowMaterial(): Promise<WindowMaterial> {
    const material = await windowManager.getWindowMaterial()
    return material
  }

  private openSettings(): void {
    windowManager.showSettings()
    console.log('[WindowAPI] 打开设置插件')
  }

  /**
   * 更新主窗口当前输入上下文，供应用快捷键启动时复用
   */
  private updateLaunchContext(context: any): void {
    windowManager.updateAppShortcutLaunchContext(context || {})
  }

  public async updateAutoBackToSearch(autoBackToSearch: string): Promise<void> {
    await windowManager.updateAutoBackToSearch(autoBackToSearch)
    console.log('[WindowAPI] 更新自动返回搜索配置:', autoBackToSearch)
  }

  public async updateWindowPositionStrategy(strategy: string): Promise<void> {
    await windowManager.updateWindowPositionStrategy(strategy)
    console.log('[WindowAPI] 更新窗口呼出位置策略:', strategy)
  }
}

export default new WindowAPI()
