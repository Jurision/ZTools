import { createHash } from 'node:crypto'
import { app, nativeTheme, protocol } from 'electron'
import { panelBackup, savePanelIcon } from './superPanelIcons'
import { promises as fs } from 'fs'
import path from 'path'
import { IconExtractor } from './native/index'

/** 图标内存缓存（LRU 淘汰，Map 按插入顺序迭代） */
const iconMemoryCache = new Map<string, Buffer>()
const MAX_ICON_CACHE = 128
const pending = new Map<string, Promise<Buffer>>()
const timestamps = new Map<string, number>()
function memoryIcon(key: string): Buffer | undefined {
  const value = iconMemoryCache.get(key)
  if (!value) return
  if (Date.now() - (timestamps.get(key) ?? 0) > 30000) {
    timestamps.delete(key)
    iconMemoryCache.delete(key)
    return
  }
  iconMemoryCache.delete(key)
  iconMemoryCache.set(key, value)
  return value
}
// Bounded direct-mapped disk cache. Never persist mutable link targets, images or clipboard/file-history paths.
async function executableIcon(file: string, load: () => Promise<Buffer>): Promise<Buffer> {
  if (process.platform !== 'win32' || !/^[a-z]:[\\/].+\.exe$/i.test(file)) return load()
  let slot: string, tag: Buffer
  try {
    const st = await fs.stat(file)
    const hash = createHash('sha256').update(file.toLowerCase()).digest()
    tag = createHash('sha256')
      .update(hash)
      .update([st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':'))
      .digest()
    slot = path.join(app.getPath('userData'), 'launcher-icon-v1', hash[0] + '.bin')
  } catch {
    return load()
  }
  try {
    const saved = await fs.readFile(slot)
    if (
      saved.subarray(0, 32).equals(tag) &&
      isPngBuffer(saved.subarray(64)) &&
      createHash('sha256').update(saved.subarray(64)).digest().equals(saved.subarray(32, 64))
    )
      return saved.subarray(64)
  } catch {
    /* cache miss */
  }
  const png = await load()
  if (png.length <= 65536 && isPngBuffer(png)) {
    try {
      await fs.mkdir(path.dirname(slot), { recursive: true })
      await fs.writeFile(slot, Buffer.concat([tag, createHash('sha256').update(png).digest(), png]))
    } catch {
      /* optional cache */
    }
  }
  return png
}

/**
 * 写入图标缓存（LRU 淘汰）
 * 命中时先 delete 再 set，保证该 key 移到 Map 末尾（最近使用）
 */
function setIconCache(key: string, buffer: Buffer): void {
  // 已存在则先删除，重新插入以刷新顺序
  if (iconMemoryCache.has(key)) {
    iconMemoryCache.delete(key)
  } else if (iconMemoryCache.size >= MAX_ICON_CACHE) {
    // 淘汰最早插入（最久未使用）的条目
    const oldest = iconMemoryCache.keys().next().value
    if (oldest !== undefined) {
      timestamps.delete(oldest)
      iconMemoryCache.delete(oldest)
    }
  }
  timestamps.set(key, Date.now())
  iconMemoryCache.set(key, buffer)
}

/**
 * 判断文件内容是否具有 PNG 文件签名。
 *
 * @param buffer 待校验的文件内容。
 * @returns 是否为 PNG 图片数据。
 */
function isPngBuffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  )
}

/**
 * 根据图标源类型读取原图或提取系统图标，并统一返回 PNG Buffer。
 *
 * @param iconPath 图片、快捷方式或可执行文件路径。
 * @returns PNG 格式的图标内容。
 * @throws 图片读取及原生图标提取都失败时抛出。
 */
async function extractIcon(iconPath: string): Promise<Buffer> {
  if (path.extname(iconPath).toLowerCase() === '.png') {
    try {
      // UWP 的 manifest 图标是图片本身，直接读取可避免得到“PNG 文件类型”通用图标。
      const imageBuffer = await fs.readFile(iconPath)
      if (isPngBuffer(imageBuffer)) {
        return imageBuffer
      }
    } catch {
      // A missing package asset must not turn into the shell's generic PNG icon.
    }
    if (panelBackup(iconPath) || /[\\/]WindowsApps[\\/]/i.test(iconPath))
      throw new Error('Missing application image')
  }

  // 可执行文件、快捷方式和非 PNG 文件继续交给平台原生图标提取器。
  const iconBuffer = await IconExtractor.getFileIcon(iconPath)
  if (!iconBuffer) {
    throw new Error('Failed to extract icon')
  }
  return iconBuffer
}

/**
 * 串行图标提取队列
 * macOS AppKit 图标 API 在高并发下可能返回 null，使用 promise 链确保每次只有一个提取任务在执行
 */
let extractionQueue: Promise<void> = Promise.resolve()

/**
 * 通过串行队列提取图标，确保原生调用不并发执行
 */
function extractIconQueued(iconPath: string): Promise<Buffer> {
  const active = pending.get(iconPath)
  if (active) return active
  const task = executableIcon(iconPath, () =>
    /\.png$/i.test(iconPath) ? extractIcon(iconPath) : serialExtract(iconPath)
  ).finally(() => pending.delete(iconPath))
  pending.set(iconPath, task)
  return task
}
function serialExtract(iconPath: string): Promise<Buffer> {
  const task = extractionQueue.then(() => extractIcon(iconPath))
  // 更新队列尾部，忽略错误不阻塞后续任务
  extractionQueue = task.then(
    () => undefined,
    () => undefined
  )
  return task
}

/**
 * 创建图标 Response
 */
function createIconResponse(buffer: Buffer): Response {
  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'content-type': 'image/png',
      'content-length': buffer.length.toString(),
      'access-control-allow-origin': '*'
    }
  })
}

/**
 * 注册 ztools-icon:// 为特权协议
 * 必须在 app.ready 之前调用
 */
export function registerIconScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'ztools-icon',
      privileges: {
        bypassCSP: true,
        secure: true,
        standard: false,
        supportFetchAPI: true,
        corsEnabled: false,
        stream: false
      }
    }
  ])
}

/**
 * 获取文件图标的 base64 Data URL（异步）
 * 支持文件路径或文件扩展名（如 ".txt"）
 */
export async function getFileIconAsBase64(filePath: string): Promise<string> {
  // 命中内存缓存（刷新 LRU 顺序）
  const cached = memoryIcon(filePath)
  if (cached) {
    return `data:image/png;base64,${cached.toString('base64')}`
  }

  const buffer = await extractIconQueued(filePath)

  // 写入内存缓存
  setIconCache(filePath, buffer)

  return `data:image/png;base64,${buffer.toString('base64')}`
}

/**
 * 在指定 session 中注册 ztools-icon:// 协议 handler
 * 供内置插件使用（外部插件不需要访问应用图标）
 */
export function registerIconProtocolForSession(targetSession: Electron.Session): void {
  if (targetSession.protocol.isProtocolHandled('ztools-icon')) {
    return
  }

  targetSession.protocol.handle('ztools-icon', async (request) => {
    try {
      const urlPath = request.url.replace('ztools-icon://', '')
      const iconPath = decodeURIComponent(urlPath)

      // 命中内存缓存：刷新 LRU 并返回
      const backup = panelBackup(iconPath)
      // Store manifests may use a white glyph on transparent pixels. Prefer the
      // package's theme-specific artwork, without leaking it into the other theme.
      const store = /[\\/]WindowsApps[\\/].+\.png$/i.test(iconPath)
      const variant = store ? (nativeTheme.shouldUseDarkColors ? 'unplated' : 'lightunplated') : ''
      const cacheKey = store ? variant + '\0' + iconPath : iconPath
      const cached = memoryIcon(cacheKey)
      if (cached) {
        if (backup && isPngBuffer(cached)) await savePanelIcon(backup, cached)
        return createIconResponse(cached)
      }

      // 未命中：通过串行队列提取图标
      let buffer: Buffer
      try {
        // Missing executable paths can also yield a generic shell icon.
        if (backup && !store) await fs.access(iconPath)
        const themed =
          store &&
          (await fs
            .readFile(iconPath.replace(/\.png$/i, '.targetsize-96_altform-' + variant + '.png'))
            .catch(() => null))
        buffer = themed && isPngBuffer(themed) ? themed : await extractIconQueued(iconPath)
        if (backup && isPngBuffer(buffer)) await savePanelIcon(backup, buffer)
      } catch (error) {
        // Never populate the source LRU with fallback bytes. Retry on the next open.
        const previous = backup && (await fs.readFile(backup).catch(() => null))
        if (previous && isPngBuffer(previous)) return createIconResponse(previous)
        throw error
      }

      // 写入内存缓存
      setIconCache(cacheKey, buffer)

      return createIconResponse(buffer)
    } catch (error) {
      console.error('[Main] 图标提取失败:', error)
      return new Response('Icon Error', { status: 404 })
    }
  })
}
