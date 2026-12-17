import {
  normalizeApplicationPath,
  normalizedApplicationName,
  type ApplicationIdentity
} from '@shared/applicationIdentity'

/**
 * Identify a single component inside a versioned update tree, never by display name alone.
 * @param app Windows application command.
 * @param history Only complete inventory comparisons may link standalone registered executables.
 * @returns Family key scoped to the installation, publisher, launch options and relative executable.
 */
export function releaseKey(app: ApplicationIdentity, history = false): string | undefined {
  const file = normalizeApplicationPath(app.path)
  const shortcut = /^(.*)\\[a-f0-9]{64}\.lnk$/.exec(file)
  const direct =
    history &&
    app.installationIdentity &&
    file.endsWith('.exe') &&
    file === normalizeApplicationPath(app.targetPath || '')
  if (!(shortcut && app.launchSignature) && !direct) return
  if (
    !app.targetPath ||
    !app.targetProductName ||
    !app.targetPublisher ||
    app.webApplicationIdentity ||
    app.launchVariants?.length
  )
    return
  const target = normalizeApplicationPath(app.targetPath)
  if (!target.endsWith('.exe')) return
  // Explicit release trees also cover portable builds. A plain dotted folder is ambiguous
  // unless both entries share a registered installation. Keep year-labelled editions apart.
  const explicit =
    /\\((?:releases?|versions?|builds?)\\|app-)(?:v?\d+(?:\.\d+){1,4}(?:[-+][\w.-]+)?|\d{8}[-_]\d{6})(?=\\)/
  const dotted = /\\v?(?!(?:19|20)\d{2}\.)\d+(?:\.\d+){1,4}(?=\\)/
  const pattern = explicit.test(target)
    ? target.replace(explicit, '\\$1*')
    : app.installationIdentity && dotted.test(target)
      ? target.replace(dotted, '\\*')
      : undefined
  if (!pattern) return
  return JSON.stringify([
    shortcut?.[1] ?? 'registered-executable',
    pattern,
    app.installationIdentity,
    normalizedApplicationName(app.name),
    normalizedApplicationName(app.targetProductName),
    normalizedApplicationName(app.targetPublisher),
    app.argumentSignature || app.launchSignature || 'default',
    !!app.runAsAdmin
  ])
}

/**
 * Fold only superseded private shortcuts into the unique currently advertised release.
 * Two live links, different registrations, or no evidence of a winner preserve separate versions.
 * @param items Resolved commands from a complete scan or an existing cache.
 * @returns Active launchers with retired routes for history matching, never new launch variants.
 */
export function foldReleaseCopies<T extends ApplicationIdentity>(items: T[]): T[] {
  const groups = new Map<string, T[]>()
  for (const app of items) {
    const key = releaseKey(app)
    if (!key) continue
    const group = groups.get(key) ?? []
    group.push(app)
    groups.set(key, group)
  }
  const retired = new Set<T>()
  const replacements = new Map<T, T>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const active = group.filter((app) =>
      app.sourcePaths?.some(
        (p) =>
          /\.lnk$/i.test(p) && normalizeApplicationPath(p) !== normalizeApplicationPath(app.path)
      )
    )
    if (active.length !== 1) continue
    const current = active[0]
    const prior = new Set(current.previousLaunchPaths)
    let date: number | undefined
    let replaced = false
    for (const old of group) {
      if (
        old === current ||
        normalizeApplicationPath(old.targetPath!) === normalizeApplicationPath(current.targetPath!)
      )
        continue
      replaced = true
      retired.add(old)
      prior.add(old.path)
      for (const route of old.previousLaunchPaths || []) prior.add(route)
      if (old.installedAtMs && (!date || old.installedAtMs < date)) date = old.installedAtMs
    }
    prior.delete(current.path)
    if (replaced) {
      const next = { ...current, previousLaunchPaths: [...prior] }
      if (date) {
        next.installedAtMs = Math.min(date, current.installedAtMs || date)
        delete next.unknownOriginalDate
      } else {
        // An existing undated release is evidence against promoting a fresh updater timestamp.
        delete next.installedAtMs
        next.unknownOriginalDate = true
      }
      replacements.set(current, next)
    }
  }
  return retired.size
    ? items.filter((app) => !retired.has(app)).map((app) => replacements.get(app) ?? app)
    : items
}
