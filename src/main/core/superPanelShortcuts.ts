import { dialog, type BrowserWindow } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { makePanelWebsite, parsePanelWebsite } from '../../shared/superPanelWebsite'

import {
  keyboardIcon,
  windowOnlyKeys,
  parsePanelKeys,
  parseHotkeyMode,
  type HotkeyMode
} from '../../shared/panelHotkey'

type Kind = 'hotkey' | 'website' | 'file' | 'folder' | 'app'
export interface PanelEntry {
  path?: string
  name: string
  type?: string
  featureCode?: string
  icon?: string
  panelName?: string
  panelIcon?: string
  hotkeyMode?: HotkeyMode
  id?: string
  isFolder?: boolean
  items?: PanelEntry[]
}
export interface PanelDraft {
  kind: Kind
  hotkeyMode?: HotkeyMode
  path: string
  name?: string
  icon?: string
  original?: Pick<PanelEntry, 'type' | 'name' | 'path' | 'featureCode'>
  appName?: string
  appIcon?: string
  folderId?: string
}

/**
 * Pick a path or read the selected artwork itself for decoding by Chromium.
 * @param owner Active super panel.
 * @param kind Which target or artwork to pick.
 * @returns Selected path or encoded image source, or an empty string on cancellation.
 * @throws Error for unsupported inputs or undecodable artwork.
 */
export async function pickPanelAsset(owner: BrowserWindow, kind: string): Promise<string> {
  if (!['file', 'folder', 'app', 'icon'].includes(kind)) throw new Error('选择类型无效')
  const filters =
    kind === 'icon'
      ? [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'ico'] }]
      : kind === 'app' && process.platform === 'win32'
        ? [{ name: '应用或快捷方式', extensions: ['exe', 'lnk'] }]
        : []
  const { canceled, filePaths } = await dialog.showOpenDialog(owner, {
    properties: [kind === 'folder' ? 'openDirectory' : 'openFile'],
    filters
  })
  const file = filePaths[0]
  if (canceled || !file) return ''
  if (kind !== 'icon') return file
  // getFileIcon returns the Windows file association thumbnail, not the picture inside an ICO.
  const mime: Record<string, string> = {
    '.ico': 'image/x-icon',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg'
  }
  const type = mime[path.extname(file).toLowerCase()]
  if (!type) throw new Error('请选择 PNG、JPG 或 ICO 图片')
  if ((await stat(file)).size > 16 * 1024 * 1024) throw new Error('请选择小于 16 MB 的图片')
  const bytes = await readFile(file)
  return 'data:' + type + ';base64,' + bytes.toString('base64')
}

/**
 * Build the default entry for an explicitly chosen website, installed app or local path.
 * @param draft User selection before any display overrides.
 * @returns Launchable entry with a default name and icon.
 * @throws Error for an invalid or missing target.
 */
export async function preparePanelShortcut(
  draft: Omit<PanelDraft, 'kind'> & { kind: Kind | 'auto' }
): Promise<PanelEntry> {
  if (draft.kind === 'hotkey') {
    const hotkey = parsePanelKeys(draft.path)
    if (!hotkey)
      throw new Error('单键支持 Tab、Enter、Escape、Space、方向键和 F1 至 F12，其他键请搭配修饰键')
    const hotkeyMode = parseHotkeyMode(draft.hotkeyMode)
    if (!hotkeyMode) throw new Error('请选择有效的执行方式')
    return {
      type: 'panel-hotkey',
      hotkeyMode:
        hotkey.steps.length > 1 || windowOnlyKeys.has(hotkey.path) ? 'window' : hotkeyMode,
      path: hotkey.path,
      name: hotkey.name,
      icon: keyboardIcon
    }
  }
  if (draft.kind === 'website') {
    const url = parsePanelWebsite(draft.path)
    if (!url) throw new Error('请输入有效的网页地址')
    return makePanelWebsite(url)
  }
  if (draft.kind === 'app' && draft.appName && draft.path) {
    // Keep the indexed activation target intact, including Store identifiers and app launchers.
    return { type: 'direct', path: draft.path, name: draft.appName, icon: draft.appIcon }
  }
  const location = draft.path.trim().replace(/^"(.*)"$/, '$1')
  if (!['file', 'folder', 'app', 'auto'].includes(draft.kind) || !path.isAbsolute(location))
    throw new Error('请先选择有效的本地路径')
  const target = path.normalize(location)
  const info = await stat(target).catch(() => null)
  const kind =
    draft.kind === 'auto'
      ? info?.isDirectory()
        ? 'folder'
        : /\.(exe|lnk)$/i.test(target)
          ? 'app'
          : 'file'
      : draft.kind
  const macBundle = kind === 'app' && process.platform === 'darwin' && target.endsWith('.app')
  if (kind === 'app' && process.platform === 'win32' && !/\.(exe|lnk)$/i.test(target))
    throw new Error('请选择应用程序或其快捷方式（.exe、.lnk）')
  if (!info || (kind === 'folder' || macBundle ? !info.isDirectory() : !info.isFile()))
    throw new Error('路径不存在，或与所选类型不符')
  return {
    type: kind === 'app' ? 'direct' : 'panel-' + kind,
    path: target,
    name: path.basename(target) || target,
    icon: 'ztools-icon://' + encodeURIComponent(target)
  }
}

/**
 * Apply presentation changes or insert into the latest saved group without changing command identity.
 * @param layout Current database layout.
 * @param draft Submitted shortcut and destination.
 * @param created Prepared entry for creation, absent for edits.
 * @returns The updated layout.
 * @throws Error if the shortcut or group moved, a duplicate exists, or artwork is invalid.
 */
export function applyPanelShortcut(
  layout: PanelEntry[],
  draft: PanelDraft,
  created?: PanelEntry
): PanelEntry[] {
  const folder = draft.folderId
    ? layout.find((x) => x.isFolder && x.id === draft.folderId)
    : undefined
  if (draft.folderId && !Array.isArray(folder?.items)) throw new Error('分组已变更，请重新打开面板')
  const members = folder?.items ?? layout
  const original = draft.original
  const item = original
    ? members.find(
        (x) =>
          !x.isFolder &&
          x.path === original.path &&
          x.name === original.name &&
          x.type === original.type &&
          x.featureCode === original.featureCode
      )
    : created
  if (!item) throw new Error('快捷方式已变更，请重新打开面板')
  const editingKey = original && item.type === 'panel-hotkey' && draft.kind === 'hotkey'
  const updated = editingKey ? { ...item, ...created } : { ...item }
  const key = panelTargetKey(updated)
  if (
    (!original || editingKey) &&
    key &&
    layout.some((x) =>
      (x.items ?? [x]).some(
        (member) => (!editingKey || member !== item) && panelTargetKey(member) === key
      )
    )
  )
    throw new Error(
      draft.kind === 'website' ? '这个网页已在超级面板中' : '这个快捷方式已在超级面板中'
    )
  if (
    draft.icon &&
    (draft.icon.length > 180000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(draft.icon))
  )
    throw new Error('请选择有效的图标')
  // Keep plugin identities intact. Only hotkeys may replace their action.
  const name = draft.name?.trim()
  if (name && name !== updated.name) updated.panelName = name
  else delete updated.panelName
  if (draft.icon) updated.panelIcon = draft.icon
  else delete updated.panelIcon
  const next = original ? members.map((x) => (x === item ? updated : x)) : [...members, updated]
  return folder ? layout.map((x) => (x === folder ? { ...folder, items: next } : x)) : next
}

/**
 * Produce consistent identity keys for manual and Explorer pins, including grouped entries.
 * @param item Existing or proposed panel command.
 * @returns A target key or undefined for entries without a comparable path.
 */
export function panelTargetKey(item: PanelEntry): string | undefined {
  if (!item.path || item.type === 'plugin') return undefined
  return process.platform === 'win32' && path.win32.isAbsolute(item.path)
    ? path.win32.normalize(item.path).toLowerCase()
    : item.path
}
