import { beforeEach, describe, expect, it, vi } from 'vitest'

import { EventEmitter } from 'node:events'
import { ipcMain } from 'electron'
class MockContents extends EventEmitter {
  id = 17
  destroyed = false
  isDestroyed = vi.fn(() => this.destroyed)
  close = vi.fn()
  focus = vi.fn()
  send = vi.fn()
  insertCSS = vi.fn()
}

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return {
    app: { dock: { hide: vi.fn(), show: vi.fn() } },
    screen: {
      getCursorScreenPoint: () => ({ x: -610, y: 50 }),
      getDisplayNearestPoint: () => ({ workArea: { x: -1200, y: 40, width: 1200, height: 800 } }),
      getAllDisplays: () => [{ workArea: { x: -1200, y: 40, width: 1200, height: 800 } }],
      getDisplayMatching: () => ({ workArea: { x: -1200, y: 40, width: 1200, height: 800 } })
    },
    BrowserWindow: class extends Emitter {
      constructor(public config: any) {
        super()
      }
      getBounds = () => ({ x: -1360, y: -90, width: 1500, height: 960 })
      setBounds = vi.fn()
      webContents = new MockContents()
      contentView = { addChildView: vi.fn() }
      getContentBounds = vi.fn(() => ({ width: 820, height: 420 }))
      isDestroyed = vi.fn(() => this.webContents.destroyed)
      loadURL = vi.fn()
      setAppDetails = vi.fn()
      show = vi.fn()
      close = vi.fn(() => {
        this.webContents.destroyed = true
        this.emit('closed')
      })
    },
    ipcMain: { off: vi.fn(), on: vi.fn() },
    Menu: { buildFromTemplate: vi.fn() },
    WebContentsView: class {}
  }
})

vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: vi.fn(() => ({})), dbPut: vi.fn() }
}))

vi.mock('../../src/main/utils/windowUtils', () => ({
  applyWindowMaterial: vi.fn()
}))

vi.mock('../../src/main/core/globalStyles.js', () => ({
  GLOBAL_SCROLLBAR_CSS: ''
}))

vi.mock('../../src/main/core/lmdb/lmdbInstance', () => ({
  default: { promises: { get: vi.fn() } }
}))

vi.mock('../../src/main/utils/devToolsShortcut', () => ({
  default: { register: vi.fn() },
  getDevToolsMode: vi.fn(() => 'detach')
}))

vi.mock('../../src/main/managers/pluginManager', () => ({
  registerExternalLinkInterceptor: vi.fn()
}))

vi.mock('../../src/main/core/pluginWindowManager', () => ({
  default: { closeByPlugin: vi.fn() }
}))

vi.mock('../../src/main/utils/appBundlePath', () => ({
  getPreloadPath: vi.fn(() => '/preload.js'),
  getRendererPath: vi.fn(() => '/renderer')
}))

import detachedWindowManager, {
  DETACHED_TITLEBAR_HEIGHT
} from '../../src/main/core/detachedWindowManager'

describe('DetachedWindowManager plugin upgrade surface', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(detachedWindowManager as any).detachedWindowMap = new Map()
    ;(detachedWindowManager as any).suppressedSizePersistenceWindows = new Set()
  })

  it.each([true, false])(
    'survives detached plugin teardown before closed (title focus %s)',
    (autoFocusSubInput) => {
      vi.useFakeTimers()
      vi.stubEnv('ZTOOLS_BACKGROUND_TEST', '0')
      try {
        const view = { webContents: new MockContents(), setBounds: vi.fn() }
        const win = detachedWindowManager.createDetachedWindow('/plugin', 'fixture', view as any, {
          width: 820,
          height: 420,
          title: 'fixture',
          autoFocusSubInput
        })!
        expect(win).toBeTruthy()
        if (process.platform === 'win32') {
          expect((win as any).config.x).toBe(-1010)
          expect(win.setBounds).toHaveBeenCalledWith(
            { x: -1200, y: 40, width: 1200, height: 800 },
            false
          )
        }
        win.webContents.emit('did-finish-load')
        const plugin = view.webContents
        const title = win.webContents
        // Electron releases the native backing object before the outer window closes.
        plugin.destroyed = true
        ;(view as any).webContents = undefined
        expect(() => win.emit('focus')).not.toThrow()
        expect(() => detachedWindowManager.broadcastToAllWindows('theme')).not.toThrow()
        expect(detachedWindowManager.getWindowByPluginWebContents(plugin.id)).toBeNull()
        expect(() => detachedWindowManager.closeAll()).not.toThrow()
        vi.advanceTimersByTime(150)
        expect(title.focus).not.toHaveBeenCalled()
        expect(plugin.focus).not.toHaveBeenCalled()
        expect(plugin.close).not.toHaveBeenCalled()
        expect(ipcMain.off).toHaveBeenCalledTimes(process.platform === 'darwin' ? 5 : 4)
      } finally {
        vi.useRealTimers()
        vi.unstubAllEnvs()
      }
    }
  )

  it('cleans up IPC when the native plugin contents disappear before the host closes', () => {
    vi.stubEnv('ZTOOLS_BACKGROUND_TEST', '0')
    try {
      const view = { webContents: new MockContents() }
      const host = detachedWindowManager.createDetachedWindow('/demo', 'demo', view as any, {
        width: 820,
        height: 420,
        title: 'fixture'
      })!
      ;(view as any).webContents = undefined
      host.close()
      expect(detachedWindowManager.getAllWindows()).toHaveLength(0)
      expect(ipcMain.off).toHaveBeenCalledTimes(process.platform === 'darwin' ? 5 : 4)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('closes live contents once and skips already destroyed views during batch shutdown', () => {
    vi.stubEnv('ZTOOLS_BACKGROUND_TEST', '0')
    try {
      const views = [new MockContents(), new MockContents()]
      for (const contents of views) {
        detachedWindowManager.createDetachedWindow(
          '/demo',
          'demo',
          { webContents: contents } as any,
          { width: 820, height: 420, title: 'fixture' }
        )
      }
      views[1].destroyed = true
      detachedWindowManager.closeAll()
      detachedWindowManager.closeAll()
      expect(views[0].close).toHaveBeenCalledTimes(1)
      expect(views[1].close).not.toHaveBeenCalled()
      expect(detachedWindowManager.getAllWindows()).toHaveLength(0)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.runIf(process.platform === 'win32')(
    'keeps the Windows frame inset across repeated header changes',
    () => {
      const manager = detachedWindowManager as any
      const original = manager.compactWindowHeader
      let height = 582
      let body = { x: 0, y: 40, width: 794, height: 539 }
      const window = {
        isDestroyed: () => false,
        getContentBounds: () => ({ width: 794, height: height - 3 }),
        getSize: () => [800, height],
        setSize: (width: number, next: number) => {
          expect(width).toBe(800)
          height = next
        },
        setMinimumSize: vi.fn(),
        webContents: new MockContents()
      }
      manager.detachedWindowMap.set('header', {
        window,
        view: { getBounds: () => body, setBounds: (bounds: typeof body) => (body = bounds) }
      })
      try {
        manager.compactWindowHeader = true
        for (const compact of [false, true, false, true]) {
          detachedWindowManager.setCompactWindowHeader(compact)
          expect(body.y).toBe(compact ? 40 : 52)
          expect(body.height).toBe(539)
          expect(window.getContentBounds().height).toBe(body.height + body.y)
        }
      } finally {
        manager.compactWindowHeader = original
        manager.detachedWindowMap.delete('header')
      }
    }
  )

  it('collapses only the matching detached titlebar and restores its original size', () => {
    const setContentSize = vi.fn()
    const show = vi.fn()
    const focus = vi.fn()
    const setBounds = vi.fn()
    const info = {
      window: {
        isDestroyed: vi.fn(() => false),
        webContents: { id: 17 },
        getContentBounds: vi.fn(() => ({ x: 40, y: 80, width: 820, height: 472 })),
        setContentSize,
        show,
        focus
      },
      view: { setBounds },
      pluginName: 'demo',
      pluginPath: '/plugins/demo',
      isAlwaysOnTop: false,
      lastFocusTarget: 'plugin',
      savedFocusTarget: 'plugin'
    }
    ;(detachedWindowManager as any).detachedWindowMap.set('window-1', info)

    const snapshot = detachedWindowManager.collapsePluginForUpgrade('demo', '/plugins/demo', {
      id: 17
    } as Electron.WebContents)

    expect(snapshot).toEqual({
      windowId: 'window-1',
      pluginName: 'demo',
      pluginPath: '/plugins/demo',
      width: 820,
      viewHeight: 420
    })
    expect(setBounds).toHaveBeenNthCalledWith(1, {
      x: 0,
      y: DETACHED_TITLEBAR_HEIGHT,
      width: 820,
      height: 0
    })
    expect(setContentSize).toHaveBeenNthCalledWith(1, 820, DETACHED_TITLEBAR_HEIGHT)

    expect(detachedWindowManager.restorePluginAfterFailedUpgrade(snapshot!)).toBe(true)
    expect(setContentSize).toHaveBeenNthCalledWith(2, 820, 472)
    expect(setBounds).toHaveBeenNthCalledWith(2, {
      x: 0,
      y: DETACHED_TITLEBAR_HEIGHT,
      width: 820,
      height: 420
    })
    expect(show).toHaveBeenCalledOnce()
    expect(focus).toHaveBeenCalledOnce()
  })

  it('does not collapse a detached window for a different titlebar sender', () => {
    const setContentSize = vi.fn()
    const setBounds = vi.fn()
    ;(detachedWindowManager as any).detachedWindowMap.set('window-1', {
      window: {
        isDestroyed: vi.fn(() => false),
        webContents: { id: 17 },
        getContentBounds: vi.fn(),
        setContentSize
      },
      view: { setBounds },
      pluginName: 'demo',
      pluginPath: '/plugins/demo'
    })

    const snapshot = detachedWindowManager.collapsePluginForUpgrade('demo', '/plugins/demo', {
      id: 99
    } as Electron.WebContents)

    expect(snapshot).toBeNull()
    expect(setContentSize).not.toHaveBeenCalled()
    expect(setBounds).not.toHaveBeenCalled()
  })
})
