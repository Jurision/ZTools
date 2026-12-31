import {
  normalizedApplicationName,
  normalizeApplicationPath,
  type ApplicationIdentity
} from './applicationIdentity'

/**
 * Describe a source only when another independent result has the same visible name.
 * @param item Canonical application with optional verified version/browser metadata.
 * @returns Compact, factual source label; unknown versions are never invented.
 */
function sourceLabel(item: ApplicationIdentity): string {
  if (item.webBrowserHost) {
    const host = item.webBrowserHost
      .split('!')[0]
      .split('_')[0]
      .replace(/^Microsoft\.MicrosoftEdge/i, 'Edge')
      .replace(/\./g, ' ')
      .replace(/\bStable\b/i, '正式版')
      .replace(/\bDev\b/i, 'Dev')
    return [
      host,
      item.webBrowserProfile && item.webBrowserProfile !== 'Default' ? item.webBrowserProfile : ''
    ]
      .filter(Boolean)
      .join(' · ')
  }
  // A host's version is not the hosted application's version (emulators and shared launchers).
  if (
    item.targetProductName &&
    item.argumentSignature &&
    item.argumentSignature !== 'default' &&
    normalizedApplicationName(item.targetProductName) !== normalizedApplicationName(item.name)
  )
    return `通过 ${item.targetProductName} 启动`
  if (item.targetVersion && !/^0(?:\.0)*$/.test(item.targetVersion.trim()))
    return `版本 ${item.targetVersion.trim()}`
  if (item.path.startsWith('uwp:')) return item.path.split('!').pop() || item.path
  const target = (item.targetPath || item.path).replace(/\\/g, '/')
  return `安装目录：${target.split('/').slice(-2, -1)[0] || target}`
}

/**
 * Ensure retained same-name installations are distinguishable without changing search/launch IDs.
 * @param entries Deduplicated applications before aliases are expanded.
 * @returns Copies with details only for colliding names, recomputed on every refresh.
 */
export function annotateApplicationChoices<T extends ApplicationIdentity>(entries: T[]): T[] {
  const groups = new Map<string, T[]>()
  for (const item of entries) {
    const key = normalizedApplicationName(item.name)
    groups.set(key, [...(groups.get(key) || []), item])
  }
  return entries.map((item) => {
    const group = groups.get(normalizedApplicationName(item.name))!
    let detail = group.length > 1 ? sourceLabel(item) : undefined
    if (detail && group.filter((other) => sourceLabel(other) === detail).length > 1)
      detail += ` · ${normalizeApplicationPath(item.targetPath || item.path)}`
    if (
      detail &&
      group.some(
        (other) =>
          other !== item &&
          normalizeApplicationPath(other.targetPath || other.path) ===
            normalizeApplicationPath(item.targetPath || item.path) &&
          sourceLabel(other) === sourceLabel(item)
      )
    )
      detail += ` · ${item.path}`
    // Label platforms only when names collide. Keep full versions and paths in the tooltip.
    const label = (entry: ApplicationIdentity) =>
      entry.webBrowserHost
        ? sourceLabel(entry)
        : /[\\/]AndrowsLauncher\.exe$/i.test(entry.targetPath || entry.path)
          ? '应用宝'
          : entry.path.startsWith('uwp:')
            ? '商店'
            : /[\\/]\.local-work[\\/]releases[\\/]/i.test(entry.targetPath || entry.path)
              ? '定制版'
              : /\.exe$/i.test(entry.targetPath || entry.path)
                ? '桌面版'
                : undefined
    const source = detail && label(item)
    const applicationSourceLabel =
      source &&
      group.some((other) => label(other) !== source) &&
      group.filter((other) => label(other) === source).length === 1
        ? source
        : undefined
    return { ...item, applicationDetail: detail, applicationSourceLabel }
  })
}

/**
 * Keep generated version/path labels off the icon grid. Retain other source labels.
 * @param item Canonical application including any disambiguation metadata.
 * @returns Inline source label, or undefined for a hover-only version detail.
 */
export function inlineApplicationDetail(item: ApplicationIdentity): string | undefined {
  if (item.applicationSourceLabel) return item.applicationSourceLabel
  const detail = item.applicationDetail
  return detail && !/^版本\s/.test(detail) ? detail : undefined
}

/**
 * Format a local date without inventing clock precision for a day-only registration.
 * @param time Event timestamp in milliseconds.
 * @param observed Whether the clock refers to discovery.
 * @returns Local calendar date and optional discovery time.
 */
function activityDate(time: number, observed = false): string {
  return new Date(time).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(observed ? { hour: '2-digit', minute: '2-digit', hour12: false } : {})
  })
}

/**
 * Show versions only on demand, keeping the actual application name unchanged.
 * @param item A search result or a temporary installation view row.
 * @returns Native tooltip text, also exposing update state without relying on color.
 */
export function applicationTooltip(item: ApplicationIdentity): string {
  const lines = [item.name]
  const event = item.installActivity
  if (event && item.installDisplay) {
    if (item.installDisplay === 'update' && event.updated) {
      lines.push('发现更新于 ' + activityDate(event.updated, true))
      if (event.from && event.version) lines.push(event.from + ' → ' + event.version)
    }
    if (event.installed)
      lines.push((event.reinstalled ? '重新安装于 ' : '安装于 ') + activityDate(event.installed))
    else if (event.estimated)
      lines.push(
        (event.reinstalled ? '估计重新安装于 ' : '估计安装于 ') +
          activityDate(event.estimated, true)
      )
    else if (event.detected)
      lines.push(
        (event.reinstalled ? '发现重新安装于 ' : '首次发现于 ') + activityDate(event.detected, true)
      )
  }
  if (item.applicationDetail && !inlineApplicationDetail(item)) {
    lines.push(item.applicationDetail)
  }
  return lines.join('\n')
}
