import { discoverInstalledApplications, mergeInstalledApplications } from './windowsInstalledApps'
import { extractAcronym } from '../../utils/common'
import { getWindowsFlatScanPaths, getWindowsRecursiveScanPaths } from '../../utils/systemPaths'
import { toZToolsIconUrl } from '../../common/iconUtils'
import { WindowsShortcutScanner, type WindowsShortcutInfo } from '../native/index'
import type { ApplicationScanResult, Command } from './types'
import { deduplicateApplications } from '@shared/applicationIdentity'
import { pLimit } from './utils'
import { registeredInstallTime } from './appInstallTime'
import {
  reconcileInstalledLaunchers,
  extendInstallationSnapshot,
  getRetainedLauncherCommands
} from './installedLaunchers'

// ========== 配置 ==========

// 要跳过的文件夹名称
export const SKIP_FOLDERS = [
  'sdk',
  'doc',
  'docs',
  'samples',
  'sample',
  'examples',
  'example',
  'demos',
  'demo',
  'documentation'
]

// 要跳过的快捷方式名称关键词（不区分大小写）
// 仅按名称过滤，不按目标类型/路径/扩展名过滤
// 因为扫描范围仅限开始菜单和桌面，这些位置的快捷方式都是有意放置的
export const SKIP_NAME_PATTERN =
  /^uninstall|^卸载|卸载$|website|网站|帮助|help|readme|read me|文档|manual|license|documentation/i

// ========== 辅助函数 ==========

interface WindowsScanSource {
  path: string
  recursive: boolean
}

interface WindowsScanSourceResult {
  source: WindowsScanSource
  entries: WindowsShortcutInfo[]
  error?: unknown
}

/**
 * Windows 扫描实现说明：
 *
 * 原 TS 实现里的这些步骤现在都已迁移到原生模块：
 * - 解析 desktop.ini 中的 [LocalizedFileNames] 段。
 *   desktop.ini 通常是 UTF-16LE 编码（带 BOM），部分为 UTF-8。
 *   条目值可能是纯文本或 MUI 引用（@dll,-id）。
 * - 批量解析 MUI 资源字符串（如 @%SystemRoot%\system32\shell32.dll,-22067）。
 *   通过 Win32 API 解析 Windows 系统快捷方式的本地化显示名称。
 * - 解析 .url 文件，提取 URL 和 IconFile 字段。
 *   跳过普通网页链接（http/https），保留其他应用协议（如 steam://）。
 * - 处理单个快捷方式 entry（.url / .lnk）：解析、过滤、入列。
 *   递归与扁平扫描共用，仅处理文件 entry；目录的下钻 / 跳过由原生模块决定。
 * - 从 Start Menu 根目录递归扫描全部子树。
 *   处理子目录时跳过 SDK、示例、文档等开发相关文件夹。
 * - 扁平扫描用户桌面和公共桌面。
 *   仅处理本层文件，避免遍历桌面中的大型工程目录。
 *
 * TS 层保留最终的名称过滤、图标协议封装、首字母缩写和去重，避免业务侧行为变化。
 */

// 检查是否应该跳过该快捷方式（仅按名称过滤）
export function shouldSkipShortcut(name: string): boolean {
  return SKIP_NAME_PATTERN.test(name)
}

/**
 * 将 Windows 应用图标源路径转换为动态图标协议 URL。
 *
 * @param appPath 用于提取图标的快捷方式、可执行文件或图片路径。
 * @returns 编码后的 ztools-icon URL。
 */
export function getIconUrl(appPath: string): string {
  return toZToolsIconUrl(appPath)
}

/**
 * Identify document/file launch entries without treating executable shortcuts as files.
 * @param target Resolved shortcut target or direct path.
 * @returns Whether the target is a known document or web link rather than an application.
 */
function isDocumentSearchTarget(target: string): boolean {
  return (
    /\.(?:txt|md|pdf|docx?|xlsx?|pptx?|rtf|html?|csv|png|jpe?g|gif|webp|zip|7z|rar)$/i.test(
      target
    ) || /^https?:\/\//i.test(target)
  )
}

/**
 * Classify a resolved Windows shortcut target conservatively.
 * @param target Actual launch target supplied by the native scanner.
 * @returns Optional non-application source; known executables and application protocols stay apps.
 */
function classifyResolvedSearchTarget(target: string): 'files' | 'systemSettings' | undefined {
  const value = target.trim()
  if (/^ms-settings:/i.test(value) || /\.(?:msc|cpl)$/i.test(value)) return 'systemSettings'
  if (/^(?:https?|file):/i.test(value)) return 'files'
  // Drive letters are paths, not application protocols. Keep Steam/UWP/custom app protocols.
  if (/^[a-z][a-z0-9+.-]+:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) return undefined
  if (/\.(?:exe|com|bat|cmd|app|desktop)$/i.test(value)) return undefined
  return 'files'
}

/**
 * 将原生模块扫描结果转换为 Command。
 *
 * desktop.ini 本地化名称、MUI 解析、.url 解析、.lnk 目标解析已迁移到原生模块实现；
 * TS 层保留名称过滤、图标协议封装、搜索来源分类和去重字段整理。
 * @param entry 原生扫描器返回的快捷方式。
 * @returns 带搜索来源元数据的指令，或过滤后的空值。
 */
function toCommand(entry: WindowsShortcutInfo): Command | null {
  if (!entry.name || !entry.path) {
    return null
  }

  if (shouldSkipShortcut(entry.name)) {
    return null
  }

  // 始终使用原生模块返回的启动路径：
  // - .lnk：使用快捷方式路径，Windows Shell API 能正确处理参数、工作目录等
  // - .url 或 .lnk 指向 .url：使用应用协议链接（已在原生模块跳过 http/https）
  // 图标使用原生模块返回的 icon 源路径，再封装成 ztools-icon:// 协议
  return {
    name: entry.name,
    path: entry.path,
    icon: getIconUrl(entry.icon || entry.path),
    acronym: extractAcronym(entry.name),
    targetPath: entry.targetPath,
    searchSource: entry.targetPath
      ? classifyResolvedSearchTarget(entry.targetPath)
      : isDocumentSearchTarget(entry.path)
        ? 'files'
        : undefined,
    launchSignature: entry.launchSignature
  }
}

/**
 * 将未知异常转换为可持久记录的错误文本。
 *
 * @param error 捕获到的任意异常值。
 * @returns 适合日志和扫描结果的错误文本。
 */
function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 在独立 runner 中扫描单个 Windows 来源，限制失败只影响该来源。
 *
 * @param source 扫描路径及是否递归的配置。
 * @returns 当前来源扫描出的原生快捷方式条目。
 * @throws runner 启动失败、native 异常、进程退出或超时时抛出。
 */
async function scanSource(source: WindowsScanSource): Promise<WindowsShortcutInfo[]> {
  const recursivePaths = source.recursive ? [source.path] : []
  const flatPaths = source.recursive ? [] : [source.path]
  return WindowsShortcutScanner.scan(recursivePaths, flatPaths, SKIP_FOLDERS)
}

/**
 * 扫描单个来源并把失败转换为结构化结果，避免并发池提前终止。
 *
 * @param source 扫描路径及递归配置。
 * @returns 当前来源的条目或失败原因。
 */
async function scanSourceSafely(source: WindowsScanSource): Promise<WindowsScanSourceResult> {
  try {
    return { source, entries: await scanSource(source) }
  } catch (error) {
    return { source, entries: [], error }
  }
}

/**
 * Group installed applications while preserving alternative names and original launch actions.
 * @param apps Scanned entries, optionally including the legacy temporary target field.
 * @returns Clean commands; aliases and unresolved shortcuts remain available.
 */
export function deduplicateCommands(apps: (Command & { _dedupeTarget?: string })[]): Command[] {
  return deduplicateApplications(
    apps.map(({ _dedupeTarget, ...entry }) => ({
      ...entry,
      ...(_dedupeTarget && !entry.targetPath ? { targetPath: _dedupeTarget } : {})
    }))
  )
}

/**
 * 扫描 Windows 快捷方式并转换为去重后的应用命令。
 *
 * @returns 扫描出的应用、完整性标记和失败来源摘要。
 */
export async function scanApplications(): Promise<ApplicationScanResult> {
  let available: Command[] = []
  try {
    // 每个来源使用独立 runner，单个目录超时或崩溃时仍保留其他来源结果。
    const sources: WindowsScanSource[] = [
      ...getWindowsRecursiveScanPaths().map((path) => ({ path, recursive: true })),
      ...getWindowsFlatScanPaths().map((path) => ({ path, recursive: false }))
    ]
    const sourceResults = await pLimit(
      sources.map((source) => () => scanSourceSafely(source)),
      2
    )
    const nativeEntries: WindowsShortcutInfo[] = []
    const errors: string[] = []

    // 汇总成功来源；失败来源只记录诊断，不丢弃其他 runner 的结果。
    sourceResults.forEach((result) => {
      if (!result.error) {
        nativeEntries.push(...result.entries)
        return
      }

      const { source } = result
      const message = `${source.recursive ? 'recursive' : 'flat'}:${source.path}: ${getErrorMessage(result.error)}`
      errors.push(message)
      console.error(`[Scanner] Windows 来源扫描失败，已跳过 ${source.path}:`, result.error)
    })

    const apps: (Command & { _dedupeTarget?: string })[] = []
    for (const entry of nativeEntries) {
      try {
        // 业务字段转换失败只跳过当前快捷方式，不影响其他已解析条目。
        const command = toCommand(entry)
        if (command) apps.push(command)
      } catch (error) {
        errors.push(`shortcut:${entry.path}: ${getErrorMessage(error)}`)
        console.error(`[Scanner] Windows 快捷方式转换失败，已跳过 ${entry.path}:`, error)
      }
    }

    available = apps
    let retained: Command[] = []
    try {
      retained = await getRetainedLauncherCommands()
    } catch (error) {
      errors.push(`retained:${getErrorMessage(error)}`)
    }
    const scanEntries = [...retained, ...apps]
    const installed = await discoverInstalledApplications(scanEntries)
    // Preserve the previous full cache when any discovery source is partial or unavailable.
    if (!installed.complete) errors.push(`installed:${installed.error || 'Incomplete discovery'}`)
    let independent = { commands: apps as Command[], metadata: installed.shortcuts || [] }
    if (!errors.length) {
      try {
        independent = await reconcileInstalledLaunchers(
          scanEntries,
          independent.metadata,
          installed.registrations || []
        )
      } catch (error) {
        // The private inventory may be unavailable; native shortcuts and registry candidates are independent.
        errors.push(`launchers:${getErrorMessage(error)}`)
      }
    }
    const deduplicatedApps = mergeInstalledApplications(
      independent.commands,
      installed.candidates,
      independent.metadata,
      installed.registrations
    )

    // Associate registry dates after deduplication, without reading executables on each home view.
    for (const app of deduplicatedApps) {
      const date = registeredInstallTime(app, installed.registrations || [])
      if (date) app.installedAtMs = date
    }
    available = deduplicatedApps
    console.log(
      `[Scanner] native 扫描完成: ${nativeEntries.length} 个条目 -> ${deduplicatedApps.length} 个应用`
    )

    return {
      apps: deduplicatedApps,
      ...(installed.registrationSnapshot
        ? { registrationSnapshot: await extendInstallationSnapshot(installed.registrationSnapshot) }
        : {}),
      complete: errors.length === 0,
      errors
    }
  } catch (error) {
    console.error('[Scanner] native Windows 应用扫描失败:', error)
    return { apps: available, complete: false, errors: [getErrorMessage(error)] }
  }
}
