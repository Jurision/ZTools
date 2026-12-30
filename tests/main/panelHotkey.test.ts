import { describe, it, expect, vi } from 'vitest'
import { parsePanelHotkey } from '../../src/shared/panelHotkey'
import { sendPanelHotkey } from '../../src/main/core/panelHotkey'
import {
  applyPanelShortcut,
  preparePanelShortcut,
  type PanelDraft
} from '../../src/main/core/superPanelShortcuts'
vi.mock('electron', () => ({ dialog: {} }))

describe('panel keyboard shortcuts', () => {
  const draft: PanelDraft = { kind: 'hotkey', path: 'Ctrl+Win+O' }
  it('normalizes order and rejects text, code, duplicate modifiers and unsupported sequences', () => {
    expect(parsePanelHotkey(draft.path)).toEqual({
      path: 'Win+Ctrl+O',
      name: '屏幕键盘',
      key: 'o',
      modifiers: ['win', 'ctrl']
    })
    expect(parsePanelHotkey('F5')?.key).toBe('f5')
    for (const bad of [
      'Win',
      'A',
      'Ctrl+Ctrl+C',
      'Win+X+Y',
      'Ctrl+F29',
      'Win+O;cmd',
      'Alt+',
      '',
      null,
      42
    ])
      expect(parsePanelHotkey(bad)).toBeNull()
  })
  it.each(['Tab', 'Enter', 'Space', 'Escape', 'Left', 'Right', 'Up', 'Down'])(
    'stores and sends %s once without modifiers after restoring focus',
    async (path) => {
      const item = await preparePanelShortcut({ ...draft, path, hotkeyMode: 'global' })
      expect(item).toMatchObject({ path, hotkeyMode: 'window', name: path })
      const io = {
        hide: vi.fn(),
        panelHandle: 7,
        active: vi.fn().mockReturnValueOnce({ hwnd: 7 }).mockReturnValue({ hwnd: 42, pid: 99 }),
        tap: vi.fn(() => true)
      }
      expect(await sendPanelHotkey(path, [item], { hwnd: 42, pid: 99 }, io)).toBe(true)
      expect(io.active).toHaveBeenCalledTimes(2)
      expect(io.tap.mock.calls).toEqual([[path.toLowerCase()]])
      expect(io.hide.mock.invocationCallOrder[0]).toBeLessThan(io.tap.mock.invocationCallOrder[0])
    }
  )
  it('never sends standalone Tab to a missing or changed target even with a global mode from import', async () => {
    const item = {
      ...(await preparePanelShortcut({ ...draft, path: 'Tab' })),
      hotkeyMode: 'global' as const
    }
    const io = { hide: vi.fn(), active: () => ({ hwnd: 42, pid: 8 }), tap: vi.fn(() => true) }
    for (const previous of [null, { hwnd: 43 }, { hwnd: 42, pid: 7 }])
      expect(await sendPanelHotkey('Tab', [item], previous, io)).toBe(false)
    expect(io.tap).not.toHaveBeenCalled()
    expect(parsePanelHotkey('Shift+Tab')?.modifiers).toEqual(['shift'])
  })
  it('edits a grouped shortcut while keeping its custom label and artwork and prevents duplicates', async () => {
    const original = await preparePanelShortcut(draft)
    const group = { name: 'Test', id: 'g', isFolder: true, items: [original] }
    expect(() => applyPanelShortcut([group], draft, original)).toThrow('已在')
    const edit = {
      ...draft,
      path: 'Ctrl+Shift+S',
      name: 'Save',
      folderId: 'g',
      icon: 'data:image/png;base64,YQ==',
      original
    }
    const [updated] = applyPanelShortcut([group], edit, await preparePanelShortcut(edit))
    expect(updated.items?.[0]).toMatchObject({
      path: 'Ctrl+Shift+S',
      panelIcon: edit.icon,
      panelName: 'Save'
    })
  })
  it('sends one system shortcut before hiding even if focus cannot return', async () => {
    const item = await preparePanelShortcut(draft)
    const focus = null
    const io = {
      hide: vi.fn(),
      active: vi.fn().mockReturnValueOnce(null).mockReturnValue(focus),
      tap: vi.fn(() => true)
    }
    expect(
      await sendPanelHotkey(item.path, [{ name: 'g', isFolder: true, items: [item] }], focus, io)
    ).toBe(true)
    expect(io.active).not.toHaveBeenCalled()
    expect(io.tap.mock.invocationCallOrder[0]).toBeLessThan(io.hide.mock.invocationCallOrder[0])
    expect(io.tap.mock.calls).toEqual([['o', 'win', 'ctrl']])
  })
  it('waits for focus before sending application and clipboard commands', async () => {
    for (const path of ['Ctrl+V', 'Win+V']) {
      const item = await preparePanelShortcut({ ...draft, path })
      const io = {
        hide: vi.fn(),
        active: vi.fn().mockReturnValueOnce(null).mockReturnValue({ hwnd: 42 }),
        tap: vi.fn(() => true)
      }
      expect(await sendPanelHotkey(path, [item], { hwnd: 42 }, io)).toBe(true)
      expect(io.active).toHaveBeenCalledTimes(2)
      expect(io.hide.mock.invocationCallOrder[0]).toBeLessThan(io.tap.mock.invocationCallOrder[0])
    }
  })
  it('does not send unknown commands or type into a different window', async () => {
    const item = await preparePanelShortcut({ ...draft, path: 'Ctrl+C' })
    const io = { hide: vi.fn(), active: () => ({ hwnd: 3 }), tap: vi.fn(() => true) }
    expect(await sendPanelHotkey('Ctrl+V', [item], { hwnd: 2 }, io)).toBe(false)
    expect(io.hide).not.toHaveBeenCalled()
    expect(await sendPanelHotkey(item.path, [item], { hwnd: 2 }, io)).toBe(false)
    expect(io.tap).not.toHaveBeenCalled()
  })
})
it('dispatches arbitrary global combinations without requiring a previous window', async () => {
  const item = await preparePanelShortcut({
    kind: 'hotkey',
    path: 'Ctrl+Shift+K',
    hotkeyMode: 'global'
  })
  const io = { hide: vi.fn(), active: vi.fn(), tap: vi.fn(() => true) }
  expect(await sendPanelHotkey(item.path, [item], null, io)).toBe(true)
  expect(io.active).not.toHaveBeenCalled()
  expect(io.tap.mock.calls).toEqual([['k', 'ctrl', 'shift']])
  await expect(
    preparePanelShortcut({ kind: 'hotkey', path: 'Ctrl+K', hotkeyMode: 'bad' as never })
  ).rejects.toThrow()
})
it('allows an exact same-process target and never treats a sibling or the panel as that target', async () => {
  const pin = { type: 'panel-hotkey', path: 'Ctrl+A', name: 'test' }
  const previous = { hwnd: 55, pid: process.pid }
  const io = {
    panelHandle: 11,
    restoreLocal: vi.fn(),
    hide: vi.fn(),
    active: vi.fn().mockReturnValueOnce({ hwnd: 11, pid: process.pid }).mockReturnValue(previous),
    tap: vi.fn(() => true)
  }
  expect(await sendPanelHotkey(pin.path, [pin], previous, io)).toBe(true)
  expect(io.restoreLocal).toHaveBeenCalledWith(55)
  io.active.mockReturnValue({ hwnd: 77, pid: process.pid })
  expect(await sendPanelHotkey(pin.path, [pin], previous, io)).toBe(false)
  expect(io.tap).toHaveBeenCalledTimes(1)
})
it('auto supports old Win pins during a stuck panel while strict and cancelled actions never fall back', async () => {
  const pin = { type: 'panel-hotkey', path: 'Win+Q', name: 'test' }
  const io = {
    panelHandle: 11,
    hide: vi.fn(),
    active: () => ({ hwnd: 11 }),
    tap: vi.fn(() => true)
  }
  expect(await sendPanelHotkey(pin.path, [pin], { hwnd: 55 }, io)).toBe(true)
  expect(await sendPanelHotkey(pin.path, [{ ...pin, hotkeyMode: 'window' }], null, io)).toBe(false)
  expect(
    await sendPanelHotkey(
      pin.path,
      [pin],
      { hwnd: 55 },
      { ...io, cancelled: vi.fn().mockReturnValueOnce(false).mockReturnValue(true) }
    )
  ).toBe(false)
  expect(io.tap).toHaveBeenCalledTimes(1)
})
