import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WindowAPI } from '../../src/main/api/renderer/window'

const mock = vi.hoisted(() => ({
  ipc: new Map<string, (...args: any[]) => void>(),
  getMainWindowHeaderHeight: vi.fn(() => 48),
  getCurrentDisplayId: vi.fn(() => 1),
  saveWindowPosition: vi.fn()
}))
vi.mock('electron', () => ({
  ipcMain: {
    on: (name: string, cb: (...args: any[]) => void) => mock.ipc.set(name, cb),
    handle: vi.fn()
  },
  screen: {
    getCursorScreenPoint: () => ({}),
    getDisplayNearestPoint: () => ({ workAreaSize: { height: 800 } })
  }
}))
vi.mock('../../src/main/common/constants.js', () => ({ WINDOW_WIDTH: 650 }))
vi.mock('../../src/main/managers/windowManager.js', () => ({ default: mock }))

/**
 * Simulate native teardown even when the JS wrapper still exists.
 * @returns Controller, native stub and renderer event helper.
 */
function fixture() {
  const api = new WindowAPI()
  const win = Object.assign(new EventEmitter(), {
    destroyed: false,
    isDestroyed: () => win.destroyed,
    webContents: { id: 5 },
    getPosition: vi.fn(() => [1, 2]),
    getSize: vi.fn(() => [650, 310]),
    setPosition: vi.fn(),
    setOpacity: vi.fn(),
    setBounds: vi.fn(() => {
      if (win.destroyed) throw new TypeError('Object has been destroyed')
    })
  })
  api.init(win as unknown as Electron.BrowserWindow)
  return {
    api,
    win,
    send: (event: string, arg: unknown) => mock.ipc.get(event)!({ sender: win.webContents }, arg)
  }
}
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  mock.ipc.clear()
})
describe('main window teardown', () => {
  it('resizes a live window but ignores late IPC before closed is emitted', () => {
    const { api, win, send } = fixture()
    send('resize-window', 1234)
    expect(win.setBounds).toHaveBeenCalledWith({ width: 650, height: 800 })
    win.destroyed = true
    send('resize-window', 200)
    send('set-window-size-lock', true)
    api.setWindowPosition(1, 2)
    api.setWindowOpacity(0.5)
    expect(api.getWindowPosition()).toEqual({ x: 0, y: 0 })
    expect(win.getSize).not.toHaveBeenCalled()
    expect(win.setPosition).not.toHaveBeenCalled()
    expect(win.setOpacity).not.toHaveBeenCalled()
    expect(win.setBounds).toHaveBeenCalledTimes(1)
  })
  it('clears pending moves on close and blocks late lock release', () => {
    vi.useFakeTimers()
    const { win, send } = fixture()
    send('set-window-size-lock', true)
    win.emit('move')
    win.emit('closed')
    send('set-window-size-lock', false)
    vi.advanceTimersByTime(600)
    expect(win.getPosition).not.toHaveBeenCalled()
    expect(mock.saveWindowPosition).not.toHaveBeenCalled()
  })
  it('rechecks the native handle after measuring the header', () => {
    const { win, api } = fixture()
    mock.getMainWindowHeaderHeight.mockImplementationOnce(() => {
      win.destroyed = true
      return 48
    })
    api.resizeWindow(300)
    expect(win.setBounds).not.toHaveBeenCalled()
  })
  it('drops requests when direct process exit precedes window destruction', () => {
    const { api, win, send } = fixture()
    api.cleanup()
    send('resize-window', 123)
    expect(win.setBounds).not.toHaveBeenCalled()
  })
})
