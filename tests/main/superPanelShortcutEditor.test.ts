import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  applyPanelShortcut,
  preparePanelShortcut,
  type PanelDraft
} from '../../src/main/core/superPanelShortcuts'
vi.mock('electron', () => ({ app: {}, dialog: {}, nativeImage: {} }))
const shortcut: PanelDraft = { kind: 'website', path: 'example.org' }
describe('super panel shortcut editor', () => {
  it('keeps original launch identity, preserves siblings and removes display overrides on reset', () => {
    const command = {
      name: '命令',
      type: 'plugin',
      path: '/sample',
      featureCode: 'one',
      icon: 'original'
    }
    const sibling = { ...command, featureCode: 'two' }
    const source = [{ name: 'Group', isFolder: true, id: 'g', items: [command, sibling] }]
    const draft = {
      ...shortcut,
      original: command,
      folderId: 'g',
      name: '显示名',
      icon: 'data:image/png;base64,aaaa'
    }
    const applied = applyPanelShortcut(source, draft)
    expect(applied[0].items).toEqual([
      { ...command, panelName: draft.name, panelIcon: draft.icon },
      sibling
    ])
    expect(applyPanelShortcut(applied, { ...draft, name: '', icon: '' })).toEqual(source)
    expect(source[0].items[0]).toBe(command)
    expect(() => applyPanelShortcut(applied, { ...draft, folderId: 'missing' })).toThrow('分组')
    expect(() => applyPanelShortcut([], { ...draft, folderId: undefined })).toThrow(
      '快捷方式已变更'
    )
  })
  it('preserves existing data on duplicate or invalid artwork', async () => {
    const command = await preparePanelShortcut(shortcut)
    const entries = [{ name: 'Group', id: 'g', isFolder: true, items: [command] }]
    expect(() => applyPanelShortcut(entries, shortcut, command)).toThrow('已在超级面板中')
    expect(() =>
      applyPanelShortcut([], { ...shortcut, icon: 'https://example.org/a.png' }, command)
    ).toThrow('图标')
  })
  it('validates local target type, missing files, and preserves both browsed and indexed launch paths', async () => {
    const temporary = await mkdtemp(path.join(os.tmpdir(), 'panel-editor-'))
    try {
      const folder = path.join(temporary, '资料'),
        file = path.join(folder, '笔记.txt'),
        appFile = path.join(folder, 'Sample.exe')
      await mkdir(folder)
      await writeFile(file, 'test')
      await writeFile(appFile, 'fixture')
      expect(await preparePanelShortcut({ kind: 'folder', path: folder })).toMatchObject({
        type: 'panel-folder',
        name: '资料',
        path: folder
      })
      expect(await preparePanelShortcut({ kind: 'file', path: '"' + file + '"' })).toMatchObject({
        type: 'panel-file',
        name: '笔记.txt',
        path: file
      })
      expect(await preparePanelShortcut({ kind: 'app', path: appFile })).toMatchObject({
        type: 'direct',
        path: appFile
      })
      expect(
        await preparePanelShortcut({ kind: 'app', appName: 'Sample', path: 'uwp:Fixture!App' })
      ).toMatchObject({ type: 'direct', path: 'uwp:Fixture!App' })
      await expect(preparePanelShortcut({ kind: 'folder', path: file })).rejects.toThrow()
      await expect(preparePanelShortcut({ kind: 'file', path: folder })).rejects.toThrow()
      await expect(
        preparePanelShortcut({ kind: 'file', path: path.join(folder, 'missing') })
      ).rejects.toThrow()
      if (process.platform === 'win32')
        await expect(preparePanelShortcut({ kind: 'app', path: file })).rejects.toThrow('.exe')
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  })
})
