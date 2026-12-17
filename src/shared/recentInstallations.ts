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
 * Sort dated products for the installation view without mutating search or usage history.
 * @param apps Unique visible applications in catalog order.
 * @returns Newest first, excluding undated and auxiliary entries.
 */
export function recentlyInstalledApps<T extends ApplicationIdentity>(apps: T[]): T[] {
  return apps
    .filter((app) => !!app.installedAtMs && !isMaintenanceEntry(app))
    .sort((a, b) => b.installedAtMs! - a.installedAtMs!)
}
