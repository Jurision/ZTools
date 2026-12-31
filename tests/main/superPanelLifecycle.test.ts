import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EventEmitter } from 'node:events'
import { nativeMenuOwners } from '../../src/main/core/nativeMenuOwners.js'
const mocks = vi.hoisted(() => ({
  on: vi.fn(),
  removeListener: vi.fn(),
  handle: vi.fn(),
  removeHandler: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  monitoring: false,
  listen: vi.fn(),
  acquire: vi.fn(() => true),
  release: vi.fn(),
  toDip: vi.fn((p: { x: number; y: number }) => p),
  cursor: vi.fn(() => ({ x: 10, y: 20 })),
  dbGet: vi.fn(),
  dbPut: vi.fn(),
  copied: vi.fn(),
  manual: vi.fn(),
  translate: vi.fn(),
  send: vi.fn(),
  simulate: vi.fn(),
  ignoreHotkeys: vi.fn(() => false),
  active: vi.fn(),
  browserWindow: vi.fn()
}))
vi.mock('../../src/main/core/panelSelection', () => ({
  readPanelSelection: mocks.copied,
  copyPanelSelection: mocks.manual
}))
vi.mock('uiohook-napi', () => ({ UiohookKey: { Escape: 1, Tab: 15 } }))
vi.mock('../../src/main/core/globalInputManager.js', () => ({
  default: { acquire: mocks.acquire, release: mocks.release, on: mocks.listen }
}))
vi.mock('electron', () => ({
  ipcMain: {
    on: mocks.on,
    removeListener: mocks.removeListener,
    handle: mocks.handle,
    removeHandler: mocks.removeHandler
  },
  BrowserWindow: mocks.browserWindow,
  screen: {
    getCursorScreenPoint: mocks.cursor,
    screenToDipPoint: mocks.toDip,
    getDisplayMatching: () => ({ id: 1, workArea: { x: -1200, y: 0, width: 1200, height: 900 } })
  }
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('../../src/main/utils/appBundlePath', () => ({
  getPreloadPath: vi.fn(),
  getRendererPath: vi.fn()
}))
vi.mock('../../src/main/core/native/index.js', () => ({
  ClipboardMonitor: {},
  MouseMonitor: {
    start: mocks.start,
    stop: mocks.stop,
    get isMonitoring() {
      return mocks.monitoring
    }
  },
  WindowManager: { simulateKeyboardTap: mocks.simulate, getActiveWindow: mocks.active }
}))
vi.mock('../../src/main/core/commandLauncher/index.js', () => ({ launchApp: vi.fn() }))
vi.mock('../../src/main/api/shared/database.js', () => ({
  default: { dbGet: mocks.dbGet, dbPut: mocks.dbPut }
}))
vi.mock('../../src/main/core/dndManager.js', () => ({
  default: { shouldIgnoreHotkeys: mocks.ignoreHotkeys }
}))
vi.mock('../../src/main/api/renderer/plugins.js', () => ({
  default: { getDisabledPluginSet: () => new Set() }
}))
vi.mock('../../src/main/managers/windowManager.js', () => ({ default: {} }))
vi.mock('../../src/main/managers/clipboardManager.js', () => ({
  default: {
    temporaryCancelWatch: vi.fn(),
    getLastCopiedSequence: () => 1,
    getLastCopiedContent: mocks.copied
  }
}))
vi.mock('../../src/main/utils/windowUtils.js', () => ({
  applyWindowMaterial: vi.fn(),
  getDefaultWindowMaterial: vi.fn()
}))
vi.mock('../../src/main/core/provider/providerManager.js', () => ({
  default: { invoke: mocks.translate }
}))
vi.mock('../../src/main/utils/common', () => ({ decodeFileUrlToPath: vi.fn() }))
vi.mock('../../src/main/core/backgroundTestMode', () => ({ isBackgroundTest: () => false }))

import { SuperPanelManager } from '../../src/main/core/superPanelManager'

let manager: SuperPanelManager
beforeEach(() => {
  vi.stubEnv('ZTOOLS_BACKGROUND_TEST', '0')
  vi.clearAllMocks()
  mocks.toDip.mockImplementation((p) => p)
  mocks.monitoring = false
  mocks.start.mockImplementation(() => {
    mocks.monitoring = true
  })
  mocks.stop.mockImplementation(() => {
    mocks.monitoring = false
  })
  mocks.dbGet.mockReturnValue({ superPanelEnabled: true, superPanelMouseButton: 'right' })
  manager = new SuperPanelManager()
  manager.init({ webContents: { send: mocks.send }, isDestroyed: () => false } as any, {} as any)
})
afterEach(() => {
  manager.cleanup()
  vi.unstubAllEnvs()
})

/**
 * Stand in for a native topmost window, including cases where Windows never focuses it.
 * @returns Inert window and the existing input dispatchers. No real hooks are started.
 */
function panelFixture() {
  const model = manager as any
  const panel = Object.assign(new EventEmitter(), {
    webContents: { send: vi.fn(), isLoading: () => true },
    isDestroyed: () => false,
    isFocused: vi.fn(() => false),
    isMinimized: () => false,
    getNativeWindowHandle: () => Buffer.alloc(8),
    getBounds: vi.fn(() => ({ x: -400, y: 40, width: 300, height: 220 })),
    setBounds: vi.fn(),
    setMinimumSize: vi.fn(),
    show: vi.fn(),
    showInactive: vi.fn(),
    setFocusable: vi.fn(),
    isVisible: vi.fn(() => true),
    focus: vi.fn(),
    hide: vi.fn(),
    destroy: vi.fn(),
    loadFile: vi.fn()
  })
  model.superPanelWindow = panel
  model.panelState = 'open'
  model.windowReady = true
  const press = mocks.listen.mock.calls.find(([_, kind]) => kind === 'mousedown')![2]
  const key = mocks.listen.mock.calls.find(([_, kind]) => kind === 'keydown')![2]
  return { model, panel, press, key }
}

describe.runIf(process.platform === 'win32')('super panel dismissal', () => {
  it.each(['favorites', 'text', 'manual'])(
    'dismisses unfocused %s on outside down in display units, never on drag release',
    (kind) => {
      const { model, panel, press } = panelFixture()
      if (kind !== 'favorites') model.currentClipboardContent = { type: 'text', text: 'fixture' }
      model.currentWindowInfo = { app: 'Demo.exe' }
      mocks.toDip.mockImplementation(({ x, y }) => ({ x: x / 2, y: y / 2 }))
      press({ x: -800, y: 80 })
      press({ x: -202, y: 518 })
      expect(mocks.listen.mock.calls.some(([, event]) => event === 'mouseup')).toBe(false)
      panel.getBounds.mockReturnValue({ x: -400, y: 40, width: 440, height: 320 })
      press({ x: 48, y: 600 })
      expect(panel.hide).not.toHaveBeenCalled()
      press({ x: 80, y: 600 })
      expect(panel.hide).toHaveBeenCalledOnce()
      expect(model.currentClipboardContent).toBeNull()
      press({ x: 80, y: 600 })
      expect(panel.hide).toHaveBeenCalledOnce()
    }
  )

  it('protects popups, pickers and focused Escape for nested views', () => {
    const { model, panel, press, key } = panelFixture()
    model.pickingPanelAsset = true
    press({ x: 200, y: 450 })
    key({ keycode: 1 })
    model.pickingPanelAsset = false
    nativeMenuOwners.add(panel.webContents as any)
    press({ x: 200, y: 450 })
    nativeMenuOwners.delete(panel.webContents as any)
    panel.isFocused.mockReturnValue(true)
    key({ keycode: 1 })
    expect(panel.hide).not.toHaveBeenCalled()
    panel.isFocused.mockReturnValue(false)
    key({ keycode: 1 })
    expect(panel.hide).toHaveBeenCalledOnce()
  })

  it('cancels a first load even before the panel exists', async () => {
    const { model, press } = panelFixture()
    model.superPanelWindow = null
    // Start hidden preparation but keep the native window unavailable during cancellation.
    const prepare = vi.spyOn(model, 'prepareWindow').mockImplementation(() => null)
    let finish!: (data: unknown) => void
    mocks.copied.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    const pending = model.onMouseTriggerAsync({ x: 1, y: 2 })
    if (process.platform === 'win32') expect(prepare).toHaveBeenCalledOnce()
    press({ x: 60, y: 60 })
    finish({ type: 'text', text: 'fixture' })
    await pending
    expect(mocks.browserWindow).not.toHaveBeenCalled()
    expect(mocks.translate).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
    expect(model.panelState).toBe('idle')
  })

  it('writes once per manual panel gesture and ignores programmatic moves and the wheel editor', () => {
    const { model, panel } = panelFixture()
    model.superPanelWindow = null
    mocks.browserWindow.mockImplementationOnce(function () {
      return panel
    })
    model.resolveBounds = () => panel.getBounds()
    model.showWindow(1, 2)
    mocks.dbPut.mockClear()
    panel.emit('moved')
    panel.emit('resized')
    const bounds = { x: -780, y: 100, width: 420, height: 360 }
    for (let x = -800; x <= bounds.x; x++) panel.emit('will-move', {}, { ...bounds, x })
    expect(mocks.dbPut).not.toHaveBeenCalled()
    panel.emit('moved')
    panel.emit('moved')
    expect(mocks.dbPut).toHaveBeenCalledExactlyOnceWith(
      'super-panel-window-size',
      expect.objectContaining({ ...bounds, displayId: 1 })
    )
    panel.emit('will-resize', {}, { ...bounds, width: 500 })
    panel.emit('blur')
    panel.emit('resized')
    expect(mocks.dbPut).toHaveBeenCalledTimes(2)
    expect(mocks.dbPut).toHaveBeenLastCalledWith(
      'super-panel-window-size',
      expect.objectContaining({ ...bounds, width: 500 })
    )
    model.wheelOptions = []
    panel.emit('will-move', {}, bounds)
    panel.emit('moved')
    expect(mocks.dbPut).toHaveBeenCalledTimes(2)
  })

  it('discards the open wheel editor on blur even after the selection session ended', () => {
    const { model, panel } = panelFixture()
    model.superPanelWindow = null
    mocks.browserWindow.mockImplementationOnce(function () {
      return panel
    })
    model.resolveBounds = () => panel.getBounds()
    model.showWindow(1, 2)
    model.endSelection()
    model.wheelOptions = []
    model.pickingPanelAsset = true
    panel.emit('blur')
    expect(panel.destroy).not.toHaveBeenCalled()
    model.pickingPanelAsset = false
    panel.emit('blur')
    expect(panel.destroy).toHaveBeenCalledOnce()
    expect(model.superPanelWindow).toBeNull()
    expect(model.wheelOptions).toBeUndefined()
  })

  it('ignores a first paint after blur and refocuses on the next real summon', () => {
    const { model, panel, press } = panelFixture()
    model.superPanelWindow = null
    mocks.browserWindow.mockImplementationOnce(function () {
      return panel
    })
    model.resolveBounds = () => panel.getBounds()
    model.showWindow(1, 2)
    panel.emit('blur')
    expect(panel.hide).toHaveBeenCalledOnce()
    panel.emit('ready-to-show')
    expect(panel.show).not.toHaveBeenCalled()
    model.panelState = 'open'
    panel.isFocused.mockReturnValue(true)
    model.presentPanel(panel)
    expect(panel.focus).toHaveBeenCalledOnce()
    press({ x: 800, y: 800 })
    expect(panel.hide).toHaveBeenCalledTimes(2)
  })

  it('discards the same text from an earlier search and translation after reopening', async () => {
    const { model, panel, press } = panelFixture()
    const old = model.selectionGeneration
    let finish!: (data: unknown) => void
    mocks.translate.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    const pending = model.requestTranslation('fixture')
    press({ x: 100, y: 200 })
    model.panelState = 'open'
    const content = { type: 'text', text: 'fixture' }
    model.currentClipboardContent = content
    const reply = mocks.on.mock.calls.find(([name]) => name === 'super-panel-search-result')![1]
    reply({}, { requestId: old, clipboardContent: content, results: [] })
    finish({ text: 'delayed' })
    await pending
    expect(panel.webContents.send).not.toHaveBeenCalled()
    reply({}, { requestId: model.selectionGeneration, clipboardContent: content, results: [] })
    expect(panel.webContents.send).toHaveBeenCalledOnce()
  })

  it('does not reshow a manually hidden panel after an outside dismissal', async () => {
    const { model, panel, press } = panelFixture()
    model.hotkeyTarget = { hwnd: 45, pid: 77 }
    mocks.active.mockReturnValue({ hwnd: 45, pid: 77 })
    panel.isFocused.mockReturnValue(true)
    mocks.manual.mockImplementationOnce(async () => {
      press({ x: 0, y: 1 })
      return { text: 'late' }
    })
    await model.copySelectionFromPanel(panel.webContents)
    expect(panel.show).not.toHaveBeenCalled()
    expect(panel.webContents.send).not.toHaveBeenCalled()
    expect(model.panelState).toBe('idle')
  })

  it.each(['Tab', 'seq:Tab@150;Enter'])(
    'keeps the source focused for passive %s clicks',
    async (path) => {
      const { model, panel } = panelFixture()
      model.hotkeyTarget = { hwnd: 22, pid: 77 }
      mocks.active.mockReturnValue({ hwnd: 22, pid: 77 })
      const command = { type: 'panel-hotkey', path, hotkeyMode: 'window' }
      mocks.dbGet.mockReturnValue([command])
      mocks.simulate.mockReturnValue(true)
      model.presentPanel(panel)
      expect(panel.setFocusable).toHaveBeenCalledWith(false)
      expect(panel.showInactive).toHaveBeenCalledOnce()
      expect(panel.focus).not.toHaveBeenCalled()
      const launch = mocks.handle.mock.calls.find(([c]) => c === 'super-panel:launch')![1]
      const event = { sender: panel.webContents }
      expect((await launch({ sender: {} }, command)).success).toBe(false)
      for (const owner of [{ hwnd: 23, pid: 77 }, { hwnd: 22, pid: 78 }, null]) {
        mocks.active.mockReturnValueOnce(owner)
        expect((await launch(event, command)).success).toBe(false)
      }
      panel.isVisible.mockReturnValueOnce(false)
      expect((await launch(event, command)).success).toBe(false)
      expect(mocks.simulate).not.toHaveBeenCalled()
      expect((await launch(event, command)).success).toBe(true)
      expect(mocks.simulate.mock.calls).toEqual(path === 'Tab' ? [['tab']] : [['tab'], ['enter']])
      expect((await launch(event, command)).success).toBe(false)
      expect(panel.hide).toHaveBeenCalledOnce()
    }
  )
  it('allows editor focus only for the live panel and resets on the next summon', () => {
    const { model, panel } = panelFixture()
    model.hotkeyTarget = { hwnd: 22, pid: 77 }
    mocks.active.mockReturnValue({ hwnd: 22, pid: 77 })
    model.presentPanel(panel)
    const focus = mocks.on.mock.calls.find(([c]) => c === 'super-panel:focus-editor')![1]
    focus({ sender: {} })
    expect(panel.focus).not.toHaveBeenCalled()
    focus({ sender: panel.webContents })
    expect(panel.setFocusable).toHaveBeenLastCalledWith(true)
    expect(panel.focus).toHaveBeenCalledOnce()
    model.hideWindow()
    model.panelState = 'open'
    model.presentPanel(panel)
    expect(panel.setFocusable).toHaveBeenLastCalledWith(false)
    model.hideWindow()
    focus({ sender: panel.webContents })
    expect(panel.focus).toHaveBeenCalledOnce()
  })
  it('reacts to keyboard switches and a changed foreground when blur is missing', () => {
    vi.useFakeTimers()
    try {
      const { model, panel, key } = panelFixture()
      key({ altKey: true, keycode: 15 })
      expect(panel.hide).toHaveBeenCalledOnce()
      model.hotkeyTarget = { hwnd: 22, pid: 77 }
      model.panelState = 'open'
      mocks.active.mockReturnValue({ hwnd: 22 })
      model.presentPanel(panel)
      vi.advanceTimersByTime(250)
      expect(panel.hide).toHaveBeenCalledOnce()
      mocks.active.mockReturnValue({ hwnd: 33 })
      vi.advanceTimersByTime(250)
      expect(panel.hide).toHaveBeenCalledTimes(2)
      expect(model.foregroundTimer).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('registers once, releases only the dismissal subscriber and ignores late clicks', () => {
    const { panel, press } = panelFixture()
    manager.updateConfig({ enabled: true, mouseButton: 'right', longPressMs: 500 })
    expect(mocks.acquire).toHaveBeenCalledOnce()
    expect(mocks.listen).toHaveBeenCalledTimes(2)
    manager.cleanup()
    manager.cleanup()
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith('super-panel-dismiss')
    press({ x: 500, y: 0 })
    expect(panel.hide).not.toHaveBeenCalled()
  })
})

describe('super panel shutdown', () => {
  it.runIf(process.platform === 'win32')(
    'restricts explicit copies to the panel, returning actions locally without translation or plugin search',
    async () => {
      const model = manager as any
      const sender = { send: vi.fn() }
      const panel = {
        webContents: sender,
        isDestroyed: () => false,
        isFocused: () => true,
        isMinimized: () => false,
        getBounds: () => ({ x: 1, y: 2, width: 300, height: 280 }),
        hide: vi.fn(),
        show: vi.fn(),
        setFocusable: vi.fn(),
        isVisible: () => true,
        showInactive: vi.fn(),
        focus: vi.fn(),
        setBounds: vi.fn(),
        destroy: vi.fn()
      }
      model.hotkeyTarget = { hwnd: 45, pid: 77 }
      model.superPanelWindow = panel
      model.windowReady = true
      const copy = mocks.handle.mock.calls.find(
        ([name]) => name === 'super-panel:copy-selection'
      )![1]
      expect(await copy({ sender: {} })).toBeTruthy()
      expect(mocks.manual).not.toHaveBeenCalled()
      mocks.active.mockReturnValue({ hwnd: 45, pid: 77 })
      mocks.manual.mockResolvedValueOnce({ text: 'fixture' })
      expect(await copy({ sender })).toBe('')
      expect(mocks.manual).toHaveBeenCalledTimes(1)
      expect(sender.send).toHaveBeenCalledWith(
        'super-panel-data',
        expect.objectContaining({
          type: 'search',
          clipboardContent: { type: 'text', text: 'fixture' }
        })
      )
      expect(mocks.translate).not.toHaveBeenCalled()
      expect(mocks.send).not.toHaveBeenCalled()
      mocks.manual.mockResolvedValueOnce({ error: 'no selection' })
      expect(await copy({ sender })).toBe('no selection')
      expect(model.currentClipboardContent).toBeNull()
      mocks.manual.mockImplementationOnce(async () => {
        model.selectionGeneration++
        return { text: 'stale' }
      })
      expect(await copy({ sender })).toBeTruthy()
      expect(sender.send).toHaveBeenCalledTimes(1)
      model.superPanelWindow = null
    }
  )
  it('stops its mouse listener and removes exactly its owned IPC subscriptions once', () => {
    const ownedListeners = mocks.on.mock.calls.slice()
    const ownedHandlers = mocks.handle.mock.calls.map(([channel]) => channel)
    manager.cleanup()
    manager.cleanup()
    expect(mocks.stop).toHaveBeenCalledTimes(1)
    expect(mocks.removeListener.mock.calls).toEqual(ownedListeners)
    expect(mocks.removeHandler.mock.calls).toEqual(ownedHandlers.map((channel) => [channel]))
    manager.updateConfig({ enabled: true, mouseButton: 'right', longPressMs: 500 })
    expect(mocks.start).toHaveBeenCalledTimes(1)
  })

  it('invalidates callbacks before native stop and still removes IPC if stop fails', () => {
    mocks.stop.mockImplementation(() => {
      expect((manager as any).onMouseTrigger()).toEqual({ shouldBlock: false })
      throw new Error('fake native stop failure')
    })
    const lateUpdate = mocks.handle.mock.calls.find(
      ([channel]) => channel === 'super-panel:update-pinned-order'
    )![1]
    manager.cleanup()
    expect(mocks.removeHandler).toHaveBeenCalled()
    expect(mocks.removeListener).toHaveBeenCalled()
    expect(mocks.cursor).not.toHaveBeenCalled()
    lateUpdate({}, ['late mutation'])
    expect(mocks.dbPut).not.toHaveBeenCalled()
  })

  it('does not show a panel or start a translation when pending selection work finishes late', async () => {
    let finish!: (value: unknown) => void
    mocks.copied.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    const pending = (manager as any).onMouseTriggerAsync({ x: 10, y: 20 })
    expect(mocks.copied).toHaveBeenCalledTimes(1)
    expect(mocks.simulate).toHaveBeenCalledTimes(process.platform === 'win32' ? 0 : 1)
    manager.cleanup()
    finish({ type: 'text', text: 'fixture', data: 'fixture', timestamp: 1, sequence: 2 })
    await pending
    expect(mocks.browserWindow).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
    expect(mocks.translate).not.toHaveBeenCalled()
  })

  it('drops a translation response and queued messages after cleanup', async () => {
    let finish!: (value: unknown) => void
    mocks.translate.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    const pending = (manager as any).requestTranslation('fixture')
    manager.cleanup()
    finish({ text: 'translated fixture' })
    await pending
    expect((manager as any).pendingMessages).toEqual([])
    expect(mocks.send).not.toHaveBeenCalled()
  })
})
it.runIf(process.platform === 'win32')(
  'accepts a focused panel even when visibility lags, rejects foreign or unfocused clicks',
  async () => {
    const launch = mocks.handle.mock.calls.find(([channel]) => channel === 'super-panel:launch')![1]
    const sender = {}
    const command = { type: 'panel-hotkey', path: 'Win+Ctrl+O' }
    const panel = {
      webContents: sender,
      isDestroyed: () => false,
      getNativeWindowHandle: () => Buffer.alloc(8),
      isVisible: () => false,
      isFocused: vi.fn(() => true),
      isMinimized: () => false,
      hide: vi.fn()
    }
    ;(manager as any).superPanelWindow = panel
    mocks.dbGet.mockReturnValue([command])
    mocks.simulate.mockReturnValue(true)
    expect((await launch({ sender: {} }, command)).success).toBe(false)
    panel.isFocused.mockReturnValueOnce(false)
    expect((await launch({ sender }, command)).success).toBe(false)
    expect(mocks.simulate).not.toHaveBeenCalled()
    expect((await launch({ sender }, command)).success).toBe(true)
    expect(mocks.simulate.mock.calls).toEqual([['o', 'win', 'ctrl']])
    expect(panel.hide).toHaveBeenCalledOnce()
  }
)
it('dispatches wheel shortcuts once and rejects changed owners or a cancelled session', async () => {
  const wheel = manager as any
  const s = {
    origin: { x: 32, y: 200 },
    press: { x: 32, y: 200 },
    radius: 38,
    outer: 140,
    entered: true,
    retained: false,
    selected: 0,
    owner: 42,
    started: Date.now(),
    slots: [{ type: 'panel-hotkey', name: 'test', path: 'Win+V', hotkeyMode: 'global' }],
    info: { hwnd: 42 }
  }
  const release = { kind: 'end', x: 32, y: 100, owner: 42 }
  mocks.active.mockReturnValue({ hwnd: 42 })
  mocks.simulate.mockReturnValue(true)
  wheel.wheelSession = s
  wheel.wheelInput({ kind: 'cancel' })
  wheel.wheelInput(release)
  wheel.wheelSession = s
  wheel.wheelInput({ ...release, owner: 88 })
  wheel.wheelSession = { ...s }
  wheel.wheelInput({ ...release, y: 20 })
  wheel.wheelSession = { ...s }
  mocks.ignoreHotkeys.mockReturnValueOnce(true)
  wheel.wheelInput(release)
  expect(mocks.simulate).not.toHaveBeenCalled()
  wheel.wheelSession = s
  wheel.wheelInput(release)
  wheel.wheelInput(release)
  await Promise.resolve()
  expect(mocks.simulate.mock.calls).toEqual([['v', 'win']])
  expect(mocks.copied).not.toHaveBeenCalled()
})

it.runIf(process.platform === 'win32')(
  'shows favorites during a slow read and protects a click from late text',
  async () => {
    vi.useFakeTimers()
    try {
      const { panel, model, press } = panelFixture()
      model.hotkeyTarget = { hwnd: 42, pid: 1 }
      mocks.active.mockReturnValue({ hwnd: 42, pid: 1 })
      let finish!: (v: unknown) => void
      mocks.copied.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve
        })
      )
      const show = vi.spyOn(model, 'showWindow').mockImplementation(() => {})
      const pinned = vi.spyOn(model, 'loadPinnedCommands').mockImplementation(() => {})
      const search = vi.spyOn(model, 'requestSearch')
      const pending = model.onMouseTriggerAsync({ x: 5, y: 6 })
      await vi.advanceTimersByTimeAsync(81)
      expect(show).toHaveBeenCalledOnce()
      expect(pinned).toHaveBeenCalledOnce()
      panel.getBounds.mockReturnValue({ x: 0, y: 0, width: 300, height: 200 })
      press({ x: 30, y: 30 })
      finish({ type: 'text', text: 'fixture' })
      await pending
      expect(search).not.toHaveBeenCalled()
      expect(mocks.translate).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  }
)
