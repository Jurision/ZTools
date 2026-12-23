import { portableDiscovery } from '../../core/commandScanner/portableDiscovery'
import { ipcMain, shell } from 'electron'
import { previewFile } from '../../core/fileSearch/previewFile'
import fs from 'node:fs/promises'
import path from 'path'
import { isHiddenSearchPath } from '@shared/searchHiddenPaths'
import {
  directFilePath,
  normalizeFileSearchSettings,
  type FileSearchRequest,
  type FileSearchResponse
} from '@shared/fileSearch'
import { isBackgroundTest } from '../../core/backgroundTestMode'
import fileSearchService from '../../core/fileSearch/fileSearchService'
import databaseAPI from '../shared/database'
import { FileUsageStore } from '../../core/fileSearch/fileUsageStore'
import { writeClipboardFiles } from '../../utils/clipboardFiles'
import {
  VolumeAvailability,
  isUnavailablePath,
  readMountedRoots
} from '../../core/fileSearch/volumeAvailability'

export const fileUsageStore = new FileUsageStore(databaseAPI)

/**
 * 硬盘文件搜索 API - 主程序专用。
 * 查询本机 Everything 索引，并打开文件或其所在文件夹。
 */
export class FileSearchAPI {
  private mainWindow: Electron.BrowserWindow | null = null
  private readonly volumes = new VolumeAvailability(() =>
    isBackgroundTest() || process.env.ZTOOLS_E2E === '1'
      ? Promise.resolve(null)
      : readMountedRoots()
  )
  private readonly indexedResults = new Set<string>()
  private readonly previewCandidates = new Set<string>()
  private readonly sequences = new Map<string, number>()
  private historyCheckedAt = 0

  /**
   * Register IPC and device changes without issuing any startup searches.
   * @param mainWindow Main search window; only it may search or open files.
   * @returns No return value.
   */
  public init(mainWindow: Electron.BrowserWindow): void {
    this.mainWindow = mainWindow
    this.setupIPC()
    if (process.platform === 'win32' && !isBackgroundTest() && process.env.ZTOOLS_E2E !== '1') {
      mainWindow.hookWindowMessage(0x0219, () => {
        // Device changes invalidate the OS mount table; no directory or sleeping-disk scan.
        this.volumes.invalidate()
        mainWindow.webContents.send('file-search-refresh')
      })
    }
  }

  /**
   * Bind file-search channels to the main window only.
   * @returns No return value.
   */
  private setupIPC(): void {
    ipcMain.handle('file-search:query', async (event, request: unknown) => {
      if (event.sender.id !== this.mainWindow?.webContents.id)
        throw new Error('Invalid file search sender')
      const result = await this.search(request)
      if (result.status === 'ok') {
        for (const entry of result.items)
          if (!entry.isFolder) this.previewCandidates.add(entry.path.toLowerCase())
        while (this.previewCandidates.size > 2000)
          this.previewCandidates.delete(this.previewCandidates.values().next().value!)
      }
      return result
    })
    ipcMain.handle('file-search:preview', async (event, target: unknown, page: unknown) => {
      if (
        event.sender !== this.mainWindow?.webContents ||
        event.senderFrame !== event.sender.mainFrame ||
        typeof target !== 'string' ||
        !this.previewCandidates.has(target.toLowerCase())
      )
        return { error: '请重新选择文件' }
      const settings = normalizeFileSearchSettings(
        databaseAPI.dbGet('settings-general')?.fileSearch
      )
      if (
        isHiddenSearchPath(target, settings.hiddenPaths) ||
        isUnavailablePath(target, await this.volumes.unavailable())
      )
        return { error: '文件已隐藏或磁盘不可用' }
      // Only isolated fixtures may be read by test windows.
      const test = isBackgroundTest() || process.env.ZTOOLS_E2E === '1'
      return previewFile(
        target,
        Number(page) || 0,
        test ? process.env.ZTOOLS_DATA_ROOT || '' : undefined
      )
    })
    ipcMain.handle('file-search:open', async (event, target: unknown, reveal?: unknown) => {
      if (event.sender.id !== this.mainWindow?.webContents.id)
        throw new Error('Invalid file search sender')
      return this.open(target, reveal === true)
    })
    ipcMain.handle('file-search:add-app', async (event, target: unknown) => {
      if (
        event.sender !== this.mainWindow?.webContents ||
        event.senderFrame !== event.sender.mainFrame
      )
        throw new Error('Invalid file search sender')
      return portableDiscovery.addApplication(target)
    })
    ipcMain.handle('file-search:copy', async (event, target: unknown) => {
      if (event.sender.id !== this.mainWindow?.webContents.id)
        throw new Error('Invalid file search sender')
      return this.copy(target)
    })
  }

  /**
   * Copy a found file or folder using the existing native file clipboard format.
   * @param target Absolute filesystem path selected by the user.
   * @returns Success only after the clipboard accepts the file; failures leave the search open.
   */
  private async copy(target: unknown): Promise<{ success: boolean; error?: string }> {
    if (
      typeof target !== 'string' ||
      !path.isAbsolute(target) ||
      target.length > 4096 ||
      target.includes('\0')
    )
      return { success: false, error: '路径无效' }
    // Background automation must replace this IPC handler, never write the user's clipboard.
    if (isBackgroundTest() || process.env.ZTOOLS_E2E === '1')
      return { success: false, error: '隔离测试不写入系统剪贴板' }
    this.volumes.invalidate()
    if (isUnavailablePath(target, await this.volumes.unavailable())) {
      this.mainWindow?.webContents.send('file-search-refresh')
      return { success: false, error: '盘不在，已隐藏该盘结果' }
    }
    try {
      const info = await fs.stat(target)
      if (!info.isFile() && !info.isDirectory())
        return { success: false, error: '只能复制文件或文件夹' }
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code || '')) {
        fileUsageStore.remove(target)
        await fileSearchService.removePath(target)
        this.mainWindow?.webContents.send('file-search-refresh')
        return { success: false, error: '文件已被移动或删除' }
      }
      return { success: false, error: '无法访问文件，请检查权限' }
    }
    try {
      // Reuse file transfer semantics, not a text path, and do not open or move the source.
      return writeClipboardFiles([target])
        ? { success: true }
        : { success: false, error: '复制失败，请重试' }
    } catch {
      return { success: false, error: '复制失败，请重试' }
    }
  }

  /**
   * Attach device-local history and online-volume state, then resolve an explicitly pasted path.
   * @param input Renderer query; internal history/volume fields are always overwritten.
   * @returns Latest result set, with an existing explicit target first.
   */
  private async search(input: unknown): Promise<FileSearchResponse> {
    const request = (input && typeof input === 'object' ? input : {}) as Partial<FileSearchRequest>
    request.hiddenPaths = normalizeFileSearchSettings(
      databaseAPI.dbGet('settings-general')?.fileSearch
    ).hiddenPaths
    const channel = typeof request.channel === 'string' ? request.channel.slice(0, 32) : 'default'
    const sequence = (this.sequences.get(channel) || 0) + 1
    this.sequences.set(channel, sequence)
    const unavailableRoots = await this.volumes.unavailable()
    if (this.sequences.get(channel) !== sequence)
      return { status: 'cancelled', items: [], total: 0 }
    const history = Object.fromEntries(
      fileUsageStore.read().map((entry) => [entry.path.toLowerCase(), entry])
    )
    const result = await fileSearchService.search({ ...request, history, unavailableRoots })
    if (this.sequences.get(channel) !== sequence)
      return { status: 'cancelled', items: [], total: 0 }
    if (result.status === 'ok') {
      for (const item of result.items) this.indexedResults.add(item.path.toLowerCase())
      while (this.indexedResults.size > 2000)
        this.indexedResults.delete(this.indexedResults.values().next().value!)
      this.pruneHistory(unavailableRoots)
    }
    const direct = directFilePath(typeof request.query === 'string' ? request.query : '')
    const testing = isBackgroundTest() || process.env.ZTOOLS_E2E === '1'
    const testRoot = process.env.ZTOOLS_DATA_ROOT
    const relative =
      testRoot && direct ? path.relative(path.resolve(testRoot), path.resolve(direct)) : undefined
    const mayStat =
      !testing ||
      (relative !== undefined &&
        !path.isAbsolute(relative) &&
        relative !== '..' &&
        !relative.startsWith('..' + path.sep))
    if (
      direct &&
      mayStat &&
      !isUnavailablePath(direct, unavailableRoots) &&
      !isHiddenSearchPath(direct, request.hiddenPaths)
    ) {
      try {
        // This one filesystem read is caused by an explicit path paste/query, not index polling.
        const info = await fs.stat(direct)
        if (this.sequences.get(channel) !== sequence)
          return { status: 'cancelled', items: [], total: 0 }
        const rest = result.items.filter((item) => item.path.toLowerCase() !== direct.toLowerCase())
        result.status = 'ok'
        result.message = undefined
        result.items = [
          {
            path: direct,
            name: path.basename(direct),
            dir: path.dirname(direct),
            isFolder: info.isDirectory(),
            size: info.size,
            modified: info.mtimeMs,
            score: -1
          },
          ...rest
        ].slice(0, Number.isFinite(request.limit) ? Math.max(1, Math.min(request.limit!, 500)) : 50)
        result.total = Math.max(result.total, result.items.length)
      } catch {
        /* Index results remain useful for a path fragment or a moved target. */
      }
    }
    if (this.sequences.get(channel) !== sequence)
      return { status: 'cancelled', items: [], total: 0 }
    return result
  }

  /**
   * Validate only formerly indexed history against the index, preserving unplugged disks.
   * @param unavailableRoots Drive roots not currently mounted.
   * @returns No return value; pruning runs in the background at most every five minutes.
   */
  private pruneHistory(unavailableRoots: string[]): void {
    if (Date.now() - this.historyCheckedAt < 300_000) return
    this.historyCheckedAt = Date.now()
    const checked = fileUsageStore
      .read()
      .filter((entry) => entry.indexed && !isUnavailablePath(entry.path, unavailableRoots))
      .map((entry) => entry.path)
    if (!checked.length) return
    void fileSearchService
      .existingPaths(checked)
      .then(async (existing) => {
        if (existing !== null) {
          this.volumes.invalidate()
          const offlineNow = await this.volumes.unavailable()
          fileUsageStore.prune(
            checked.filter((target) => !isUnavailablePath(target, offlineNow)),
            existing
          )
        }
      })
      .catch(() => {})
  }

  /**
   * Open a found file or folder, or show it selected in its parent folder.
   * @param target Absolute path from a search result.
   * @param reveal True to open the containing folder with the item selected.
   * @returns Whether the item was opened, with a readable reason on failure.
   */
  private async open(
    target: unknown,
    reveal: boolean
  ): Promise<{ success: boolean; error?: string }> {
    // Only absolute local paths are accepted; nothing is interpreted as a command or URL.
    if (typeof target !== 'string' || !path.isAbsolute(target) || target.length > 4096)
      return { success: false, error: '路径无效' }
    this.volumes.invalidate()
    if (isUnavailablePath(target, await this.volumes.unavailable())) {
      this.mainWindow?.webContents.send('file-search-refresh')
      return { success: false, error: '盘不在，已隐藏该盘结果' }
    }
    try {
      await fs.stat(target)
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code || '')) {
        fileUsageStore.remove(target)
        await fileSearchService.removePath(target)
        this.mainWindow?.webContents.send('file-search-refresh')
      }
      return { success: false, error: '打不开，文件可能已被移动或删除' }
    }
    if (reveal) {
      shell.showItemInFolder(target)
    } else {
      const error = await shell.openPath(target)
      if (error) return { success: false, error: '打不开，文件可能已被移动或删除' }
    }
    fileUsageStore.record(target, this.indexedResults.has(target.toLowerCase()))
    // Same as launching an app: reset the search box and get out of the way.
    this.mainWindow?.webContents.send('app-launched')
    this.mainWindow?.hide()
    return { success: true }
  }
}

export default new FileSearchAPI()
