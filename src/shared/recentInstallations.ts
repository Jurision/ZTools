import { productFamily } from './applicationInstallation'
import { normalizeHomePreferences, type HomePreferences } from './homeLists'
import { normalizedApplicationName, type ApplicationIdentity } from './applicationIdentity'

// Only whole maintenance commands and role suffixes. Substrings such as "HelpDesk",
// "Update Studio" or "配置中心设计器" are not evidence of a secondary command.
const maintenance =
  /^(?:卸载|移除|修复|配置和卸载工具|检查更新|检查更新版本|检查新版本|检查是否有更新|帮助|使用说明|用户手册|使用指南|配置工具|配置实用程序|设置工具|维护工具|更新程序|卸载程序|uninstall|repair|check for updates?|configuration (?:tool|utility)|setup wizard|help|user (?:guide|manual)|documentation|read ?me)$/i
const roleSuffix =
  /(?:配置工具|设置工具|维护工具|升级程序|更新程序|卸载程序|帮助文档|使用说明|用户手册|使用指南|(?:^|[ _-])(?:configuration|configuration (?:tool|utility)|setup wizard|uninstall(?:er)?|updater|software update|check for updates?|help|documentation|user (?:guide|manual)|read ?me))$/i

/**
 * Keep the installation view focused on primary products. Do not change the indexed commands.
 * @param app Canonical application, with optional executable product metadata.
 * @returns Whether the entry is a maintenance action belonging to another product.
 */
function isMaintenanceEntry(app: ApplicationIdentity): boolean {
  const name = normalizedApplicationName(app.name)
  if (maintenance.test(name)) return true
  const product = normalizedApplicationName(app.targetProductName || '').replace(
    / application$/,
    ''
  )
  // A separately branded utility may itself be the installed application.
  if (product === name) return false
  if (/^(?:uninstall|repair|check for updates?)(?:\s+|$)|^卸载\s*/i.test(name)) return true
  if (roleSuffix.test(name)) return true
  // Localized action labels ("Configure Product") must identify their actual owner.
  const subject = /^(?:配置\s*|configure\s+)(.+)$/i.exec(name)?.[1]
  return (
    !!subject &&
    subject.length >= 2 &&
    (product === subject || product.startsWith(subject + ' ') || product.startsWith(subject + '('))
  )
}

/**
 * Identify separately launchable application destinations sharing a browser or emulator.
 * @param app A canonical application command.
 * @returns Whether the host's date and version must be ignored.
 */
export function hasSharedHost(app: ApplicationIdentity): boolean {
  const file = (app.targetPath || app.path).split(/[\\/]/).pop() || ''
  const mainName = productFamily(app.name.replace(/\s+(?:dev|canary|beta|nightly)$/i, ''))
  const browserItself = mainName === productFamily(app.targetProductName || '')
  return !!(
    app.webApplicationIdentity ||
    app.applicationId?.startsWith('["androws",') ||
    /^(?:androwslauncher|(?:chrome|msedge)_proxy)\.exe$/i.test(file) ||
    (app.argumentSignature &&
      app.argumentSignature !== 'default' &&
      !browserItself &&
      /^(?:(?:.*[_-])?launcher|chrome|msedge|firefox|brave|steam)\.exe$/i.test(file))
  )
}

/**
 * Decide which independently launchable apps qualify without affecting ordinary searches.
 * @param app Canonical entry with ownership/host information from the scanner.
 * @returns True for a user application, false for Windows components or maintenance entries.
 */
export function isIndependentApplication(app: ApplicationIdentity): boolean {
  const name = normalizedApplicationName(app.name)
  const target = (app.targetPath || app.path).replaceAll('/', '\\').toLowerCase()
  const file = target.slice(target.lastIndexOf('\\') + 1)
  if (!name || app.installComponent || isMaintenanceEntry(app) || /^\.(?:lnk|url|exe)$/.test(name))
    return false
  // A script shortcut represents an action, even if the interpreter is installed independently.
  if (
    /^(?:pythonw?\d*|pwsh|powershell|cmd|node|autohotkey(?:u?\d+)?)\.exe$/.test(file) &&
    app.argumentSignature &&
    app.argumentSignature !== 'default'
  )
    return false
  const product = productFamily(app.targetProductName || '')
  if (
    /^(?:microsoftwindowsoperatingsystem|windowsoperatingsystem|microsoftwindowsscripthost)$/.test(
      product
    )
  )
    return false
  if (
    /^(?:private_browsing|crashpad_handler|werfault|updatenotification|uninstallhelper|maintenanceservice)\.exe$/.test(
      file
    ) ||
    /(?:^(?:隐藏|显示|禁用|启用).*托盘图标|托盘图标[开关]|语言首选项|遥测日志|录制管理器|疑难解答|配置检查|自动恢复工具|隐私浏览|private browsing|troubleshooter|telemetry log)/i.test(
      name + ' ' + (app.targetProductName || '')
    )
  )
    return false
  if (
    !app.installOwner &&
    (/(?:^|\\)startup\\/.test(target) ||
      (!app.targetPublisher && /^0(?:\.0)*$/.test(app.targetVersion || '') && !product))
  )
    return false
  // Check resolved targets as a renamed shortcut may point at an uninstaller or maintenance task.
  if (
    /^(?:unins(?:tall(?:er)?)?\d*|setup|installer|(?:auto)?updater?|repair|maintenancetool|rundll32|regsvr32|msiexec|control|mmc|conhost|wscript|cscript)\.exe$/i.test(
      file
    )
  )
    return false
  if (
    /^[a-z]:\\windows\\(?!windowsapps\\)/i.test(target) ||
    /^uwp:(?:microsoft\.(?:windows\.|vclibs\.|net\.native\.|ui\.xaml\.|windowsappruntime\.)|windows\.immersivecontrolpanel_|[^!]+_cw5n1h2txyewy!)/i.test(
      target
    )
  )
    return false
  if (
    /^(?:关于\s*|about\s+|readme\b|release notes\b|发行说明|帮助文档|在线帮助)/i.test(name) &&
    normalizedApplicationName(app.targetProductName || '').replace(/ application$/, '') !== name
  )
    return false
  if (
    /(?:\b(?:redistributable|runtime pack|runtime library|runtime environment|driver package|language pack|webview2 runtime|update for|security update|hotfix|service manager|setup assistant)\b|可再发行组件|运行库|语言包|驱动程序包|安全更新|兼容性补丁)/i.test(
      name
    )
  )
    return false
  if (
    /^(?:microsoft )?(?:windows|\.net|visual c\+\+|asp\.net|directx)\b.*(?:\bruntime\b|framework|redist|sdk\b|desktop targeting pack)/i.test(
      name
    )
  )
    return false
  // Suite-owned helpers often have independent shortcuts, even without an auxiliary flag.
  if (
    /(?:^|\s)(?:installer|uninstaller|updater|setup|commandline|command line|service programming|render (?:client|server))(?:\s+\d{4})?$/i.test(
      name
    ) &&
    normalizedApplicationName(app.targetProductName || '').replace(/ application$/, '') !== name
  )
    return false
  return true
}

/**
 * Rank primary entries within a registered suite before considering event times.
 * @param app Potential primary application.
 * @returns Higher scores indicate stronger evidence of a primary product shortcut.
 */
function primaryRank(app: ApplicationIdentity): number {
  const name = productFamily(app.name)
  const registered = productFamily(app.installOwnerName || '')
  const binary = productFamily(
    (app.targetPath || app.path)
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.exe$/i, '') || ''
  )
  return (
    (registered === name ? 8 : 0) +
    (name === productFamily(app.targetProductName || '') ? 4 : 0) +
    (name === binary ? 2 : 0) +
    (app.argumentSignature === 'default' ? 1 : 0)
  )
}

/**
 * Keep only the primary destination of a single suite installation. Browser and Android
 * destinations, separately installed editions and ordinary search remain independent.
 * @param apps Visible commands from the home inventory.
 * @returns One primary item per registered package and independent hosted destinations.
 */
export function primaryApplications<T extends ApplicationIdentity>(apps: T[]): T[] {
  const choices = new Map<string | T, T>()
  for (const app of apps) {
    if (!isIndependentApplication(app)) continue
    const owner = app.installOwner
    const key = owner && !hasSharedHost(app) ? owner : app
    const previous = choices.get(key)
    if (!previous || primaryRank(app) > primaryRank(previous)) choices.set(key, app)
  }
  return [...choices.values()]
}

/**
 * Present new installs first, then opt-in updates, using local calendar days rather than
 * 24-hour intervals. Date-only ties use observation order, never a fabricated install time.
 * @param apps Canonical visible applications, with any matching local history attached.
 * @param preferences Saved installation preferences, defaulting to new apps in 30 days.
 * @param now Current local clock for deterministic boundary checks.
 * @returns The dated, ordered presentation list. Source entries and search results stay intact.
 */
export function recentlyInstalledApps<T extends ApplicationIdentity>(
  apps: T[],
  preferences: Partial<HomePreferences> = {},
  now = Date.now(),
  corrections: Record<string, number | 'update' | 'hide'> = {}
): T[] {
  const { installDays, showAppUpdates } = normalizeHomePreferences(preferences)
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  start.setDate(start.getDate() - installDays + 1)
  const cutoff = installDays ? start.getTime() : 0
  const rows: { app: T; time: number; seen: number; updated: boolean }[] = []
  for (const app of primaryApplications(apps)) {
    // An empty history summary is an existing application with no verified install event.
    const fix = corrections[(app.targetPath || app.path).toLowerCase()]
    if (fix === 'hide') continue
    const event =
      typeof fix === 'number'
        ? { installed: fix, updated: 0, estimated: 0, detected: 0 }
        : app.installActivity
    const updated = fix === 'update' || !!event?.updated
    if (updated && !showAppUpdates) continue
    const time = event
      ? event.updated || event.estimated || event.installed || event.detected
      : app.installedAtMs
    if (!time || !Number.isFinite(time) || time < cutoff || time > now || time < 1) continue
    rows.push({
      app: event || updated ? { ...app, installDisplay: updated ? 'update' : 'new' } : app,
      time,
      seen: event?.estimated || event?.detected || 0,
      updated
    })
  }
  return rows
    .sort((a, b) => Number(a.updated) - Number(b.updated) || b.time - a.time || b.seen - a.seen)
    .map((row) => row.app)
}
