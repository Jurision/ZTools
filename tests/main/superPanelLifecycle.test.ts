import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  on: vi.fn(),
  removeListener: vi.fn(),
  handle: vi.fn(),
  removeHandler: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  monitoring: false,
  cursor: vi.fn(() => ({ x: 10, y: 20 })),
  dbGet: vi.fn(),
  dbPut: vi.fn(),
  copied: vi.fn(),
  translate: vi.fn(),
  send: vi.fn(),
  simulate: vi.fn(),
  ignoreHotkeys: vi.fn(() => false),
  active: vi.fn(),
  browserWindow: vi.fn()
}))
vi.mock('../../src/main/core/panelSelection', () => ({ readPanelSelection: mocks.copied }))
vi.mock('electron', () => ({
  ipcMain: {
    on: mocks.on,
    removeListener: mocks.removeListener,
    handle: mocks.handle,
    removeHandler: mocks.removeHandler
  },
  BrowserWindow: mocks.browserWindow,
  screen: { getCursorScreenPoint: mocks.cursor, screenToDipPoint: (p: unknown) => p }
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
  default: { getLastCopiedSequence: () => 1, getLastCopiedContent: mocks.copied }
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

describe('super panel shutdown', () => {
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
