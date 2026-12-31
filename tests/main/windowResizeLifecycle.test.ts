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
    getDisplayMatching: ({ x }: { x: number }) => ({
      workAreaSize: { height: x < 0 ? 500 : 800 },
      workArea: { x: x < 0 ? -900 : 0, y: 0, width: 900, height: x < 0 ? 500 : 800 }
    })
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
    getBounds: vi.fn(() => ({ x: 1, y: 2, width: 650, height: 310 })),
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
  it('uses the window monitor even after the mouse moves to another screen', () => {
    const { win, send } = fixture()
    win.getBounds.mockReturnValue({ x: -900, y: 2, width: 650, height: 310 })
    send('resize-window', 760)
    expect(win.setBounds).toHaveBeenCalledWith({ width: 650, height: 500 })
  })
  it('retains requested height in transit and fits the destination on mouse up', () => {
    const { win, send } = fixture()
    win.getBounds.mockReturnValue({ x: -900, y: 2, width: 650, height: 310 })
    win.getPosition.mockReturnValue([-700, 5])
    send('set-window-size-lock', true)
    send('resize-window', 760)
    expect(win.setBounds).toHaveBeenLastCalledWith({ width: 650, height: 500 })
    win.getBounds.mockReturnValue({ x: 20, y: 2, width: 650, height: 500 })
    win.getPosition.mockReturnValue([20, 5])
    send('set-window-size-lock', false)
    expect(win.setBounds).toHaveBeenLastCalledWith({ x: 20, y: 5, width: 650, height: 760 })
    win.getBounds.mockReturnValue({ x: -900, y: 2, width: 650, height: 760 })
    win.getPosition.mockReturnValue([-700, 5])
    win.getSize.mockReturnValue([650, 760])
    send('set-window-size-lock', true)
    send('set-window-size-lock', false)
    expect(win.setBounds).toHaveBeenLastCalledWith({ x: -700, y: 0, width: 650, height: 500 })
  })
  it('drops a lock when the app loses focus before mouse up', () => {
    const { win, api, send } = fixture()
    send('set-window-size-lock', true)
    win.emit('blur')
    api.setWindowPosition(10, 20)
    expect(win.setPosition).toHaveBeenCalledWith(10, 20)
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

it('resets a missed mouse-up on placement and fits the requested height after a monitor move', () => {
  const { win, send, api } = fixture()
  Object.assign(win, { isVisible: () => true })
  send('set-window-size-lock', true)
  win.emit('ztools-placement-reset')
  api.setWindowPosition(4, 5)
  expect(win.setPosition).toHaveBeenCalledWith(4, 5)
  win.getBounds.mockReturnValue({ x: -800, y: 0, width: 650, height: 500 })
  api.resizeWindow(740)
  win.getBounds.mockReturnValue({ x: 5, y: 0, width: 650, height: 500 })
  win.emit('moved')
  expect(win.setBounds).toHaveBeenLastCalledWith({ x: 5, y: 0, width: 650, height: 740 })
  api.cleanup()
  expect(win.listenerCount('moved')).toBe(0)
})

it('does not accumulate monitor or placement callbacks across repeated hide and show', () => {
  const { win, api, send } = fixture()
  const counts = () => win.eventNames().map((k) => [k, win.listenerCount(k)])
  const initial = counts()
  for (let i = 0; i < 100; i++) {
    send('set-window-size-lock', true)
    win.emit('hide')
    win.emit('ztools-placement-reset')
    win.emit('show')
  }
  expect(counts()).toEqual(initial)
  api.cleanup()
  for (const key of ['moved', 'ztools-placement-reset']) expect(win.listenerCount(key)).toBe(0)
})
