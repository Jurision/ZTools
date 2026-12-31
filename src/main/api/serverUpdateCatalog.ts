import { app, net } from 'electron'
import { GITHUB_RELEASES_URL, getGitHubReleaseUrl } from '../../shared/updateSource'
import type { PlatformUpdateInfo, UpdateDownloadSource } from './platformUpdater/types'
import databaseAPI from './shared/database'
import { HOST_STORAGE_KEYS } from '../../shared/storageKeys'
import { resolveUpdateChannel, type UpdateChannel } from '../../shared/updateChannel'

export interface ServerUpdateInfo {
  available: boolean
  latestVersion: string
  releaseNotes: string
  publishedAt: number
}

/**
 * 返回服务端更新目录使用的系统类型。
 * @returns 当前 Electron 运行平台与架构对应的系统类型。
 */
export function getUpdateSystemType(): string {
  if (process.platform === 'win32') return 'windows-x64-installer'
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'macos-arm64' : 'macos-x64'
  if (process.platform === 'linux') return process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64'
  return `${process.platform}-${process.arch}`
}

/**
 * 根据当前应用版本和本地更新偏好选择服务端更新通道。
 * @returns 当前应使用的 stable 或 beta 通道。
 */
export function getUpdateChannel(): UpdateChannel {
  const version = app.getVersion()
  try {
    // Beta 订阅属于设备级更新偏好，自动和手动检查统一读取同一设置。
    const settings = databaseAPI.dbGet(HOST_STORAGE_KEYS.settingsGeneral)
    return resolveUpdateChannel(version, settings?.receiveBetaUpdates === true)
  } catch (error) {
    console.warn('[Updater] 读取 Beta 更新偏好失败，使用版本默认通道:', error)
    return resolveUpdateChannel(version)
  }
}

/**
 * 仅接受本仓库的独立版本，正式版在相同版本的 beta 之后。
 * @param version 三段版本号及可选的 beta 序号。
 * @returns 可按数值比较的版本分量，非法输入返回空。
 */
function parts(version: string): number[] | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/.exec(version)
  if (!match) return null
  const values = match.slice(1).map((v) => (v === undefined ? Number.MAX_SAFE_INTEGER : Number(v)))
  return values.every(Number.isSafeInteger) ? values : null
}

/**
 * 比较已校验的版本号，避免按字符串把 10 排在 2 前面。
 * @param a 候选版本。
 * @param b 当前版本。
 * @returns 正数表示候选更新。
 */
function compare(a: string, b: string): number {
  const left = parts(a)!
  const right = parts(b)!
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] - right[i]
  }
  return 0
}

/**
 * 查询公开发布，不带设备标识或用户登录信息。缺失资产的版本不提示安装。
 * @returns 当前渠道最高的完整 Windows 版本。
 * @throws GitHub 不可用或响应异常时给出检查错误。
 */
export async function fetchLatestServerUpdate(): Promise<ServerUpdateInfo | null> {
  const current = app.getVersion()
  if (
    getUpdateSystemType() !== 'windows-x64-installer' ||
    process.arch !== 'x64' ||
    !parts(current)
  )
    return null
  const beta = getUpdateChannel() === 'beta'
  const response = await net.fetch(
    'https://api.github.com/repos/Jurision/ZTools/releases?per_page=30',
    {
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15000)
    }
  )
  if (!response.ok) throw new Error('GitHub 更新检查失败 (' + response.status + ')')
  const releases = await response.json()
  if (!Array.isArray(releases)) throw new Error('GitHub 发布信息异常')
  let best: ServerUpdateInfo | null = null
  for (const item of releases) {
    if (
      item?.draft !== false ||
      typeof item.tag_name !== 'string' ||
      !item.tag_name.startsWith('jurision-')
    )
      continue
    const version = item.tag_name.slice('jurision-'.length)
    if (!parts(version) || item.prerelease !== version.includes('-') || (item.prerelease && !beta))
      continue
    if (best && compare(version, best.latestVersion) <= 0) continue
    const names = new Set(
      (Array.isArray(item.assets) ? item.assets : [])
        .filter(
          (asset: { state: string; size: number }) => asset?.state === 'uploaded' && asset.size > 0
        )
        .map((asset: { name: string }) => asset.name)
    )
    if (
      !names.has('ZTools-' + version + '-win-x64-setup.exe') ||
      !names.has(item.prerelease ? 'beta.yml' : 'latest.yml')
    )
      continue
    best = {
      available: compare(version, current) > 0,
      latestVersion: version,
      releaseNotes: typeof item.body === 'string' ? item.body : '',
      publishedAt: Date.parse(item.published_at) || 0
    }
  }
  return best
}

/**
 * 固定版本目录，禁止使用外部发布说明或镜像提供的下载地址。
 * @param version 已选中的本仓库版本。
 * @returns 应用内升级及同版本手动下载入口。
 * @throws 版本不符合本版规则时拒绝生成地址。
 */
export async function fetchServerUpdateSources(version: string): Promise<UpdateDownloadSource[]> {
  if (!parts(version)) throw new Error('无效的更新版本')
  const feedUrl = GITHUB_RELEASES_URL + '/download/jurision-' + version + '/'
  return [
    {
      id: 1,
      platformName: 'GitHub',
      isDirect: true,
      feedUrl,
      downloadUrl: feedUrl + 'ZTools-' + version + '-win-x64-setup.exe'
    },
    {
      id: 2,
      platformName: 'GitHub Release',
      isDirect: false,
      downloadUrl: getGitHubReleaseUrl(version)
    }
  ]
}

/**
 * 将服务端版本信息和下载源转换为现有更新窗口使用的数据结构。
 * @param update 服务端返回的版本信息。
 * @returns 可交给平台更新器和更新窗口使用的统一信息。
 */
export async function resolvePlatformUpdateInfo(
  update: ServerUpdateInfo
): Promise<PlatformUpdateInfo> {
  const sources = await fetchServerUpdateSources(update.latestVersion)
  const directSource = sources.find((source) => source.isDirect && source.feedUrl)
  const fallbackSource = sources.find((source) => !source.isDirect) ?? sources[0]
  return {
    version: update.latestVersion,
    changelog: update.releaseNotes,
    releaseNotes: update.releaseNotes,
    downloadUrl: directSource?.downloadUrl,
    feedUrl: directSource?.feedUrl,
    releaseUrl: fallbackSource?.downloadUrl ?? directSource?.downloadUrl,
    manualDownloadRequired: !directSource,
    sources
  }
}
