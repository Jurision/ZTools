import {
  normalizeApplicationPath,
  normalizedApplicationName,
  type ApplicationIdentity
} from '@shared/applicationIdentity'

/**
 * Identify a single component inside a versioned update tree, never by display name alone.
 * @param app A private copy of a verified Windows launcher.
 * @returns Family key scoped to the installation, publisher, launch options and relative executable.
 */
function releaseKey(app: ApplicationIdentity): string | undefined {
  const file = normalizeApplicationPath(app.path)
  const shortcut = /^(.*)\\[a-f0-9]{64}\.lnk$/.exec(file)
  if (
    !shortcut ||
    !app.targetPath ||
    !app.targetProductName ||
    !app.targetPublisher ||
    !app.launchSignature ||
    app.webApplicationIdentity ||
    app.launchVariants?.length
  )
    return
  const target = normalizeApplicationPath(app.targetPath)
  // Exclude ordinary sibling installations, calendar-year editions and non-executable entries.
  const version =
    /\\((?:releases?|versions?|builds?)\\|app-)(?:v?\d+(?:\.\d+){1,4}(?:[-+][\w.-]+)?|\d{8}[-_]\d{6})(?=\\)/
  if (!target.endsWith('.exe') || !version.test(target)) return
  return JSON.stringify([
    shortcut[1],
    target.replace(version, '\\$1*'),
    app.installationIdentity,
    normalizedApplicationName(app.name),
    normalizedApplicationName(app.targetProductName),
    normalizedApplicationName(app.targetPublisher),
    app.argumentSignature || app.launchSignature,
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
    let date = current.installedAtMs
    for (const old of group) {
      if (
        old === current ||
        normalizeApplicationPath(old.targetPath!) === normalizeApplicationPath(current.targetPath!)
      )
        continue
      retired.add(old)
      prior.add(old.path)
      for (const p of old.previousLaunchPaths || []) prior.add(p)
      if (old.installedAtMs && (!date || old.installedAtMs < date)) date = old.installedAtMs
    }
    prior.delete(current.path)
    if (prior.size)
      replacements.set(current, {
        ...current,
        previousLaunchPaths: [...prior],
        ...(date ? { installedAtMs: date } : {})
      })
  }
  return retired.size
    ? items.filter((app) => !retired.has(app)).map((app) => replacements.get(app) ?? app)
    : items
}
