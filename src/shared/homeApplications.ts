import {
  applicationResultKey,
  normalizeApplicationPath,
  type ApplicationIdentity
} from '@shared/applicationIdentity'

export interface AppUsage {
  path: string
  type: string
  subType?: string
  useCount: number
  lastUsed: number
}

/**
 * Pick one display entry per application even if a shortcut or alias repeats the main name.
 * @param apps Visible application commands, already filtered by user preferences.
 * @returns First command for each installation, retaining its metadata and date.
 */
export function uniqueHomeApps<T extends ApplicationIdentity>(apps: T[]): T[] {
  const seen = new Set<string>()
  return apps.filter((app) => {
    const key = applicationResultKey(app)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Rank only installed, visible apps, combining usage of aliases and alternate launch paths.
 * @param apps Canonical applications filtered by the user's search exclusions.
 * @param usage Existing command-history counts, before the recent list loses retired paths.
 * @returns Used applications in descending frequency, breaking ties by last launch.
 */
export function frequentlyUsedApps<T extends ApplicationIdentity>(
  apps: T[],
  usage: AppUsage[]
): T[] {
  const totals = new Map<string, { count: number; last: number }>()
  for (const item of usage) {
    // Modern records use direct/app. Older installations wrote just app.
    if (item.type !== 'app' && !(item.type === 'direct' && item.subType === 'app')) continue
    if (!item.path || !Number.isFinite(item.useCount) || !(item.useCount > 0)) continue
    const key = normalizeApplicationPath(item.path)
    const total = totals.get(key) || { count: 0, last: 0 }
    total.count += item.useCount
    total.last = Math.max(total.last, item.lastUsed || 0)
    totals.set(key, total)
  }
  // If two previously joined versions become independent again, the current owner wins.
  const activePaths = new Set(apps.map((app) => normalizeApplicationPath(app.path)))
  return apps
    .map((app) => {
      const paths = [
        app.path,
        ...(app.sourcePaths || []),
        ...(app.previousLaunchPaths || []).filter(
          (path) => !activePaths.has(normalizeApplicationPath(path))
        ),
        ...(app.launchVariants || []).map((v) => v.path)
      ]
      let count = 0
      let last = 0
      for (const path of new Set(paths.map(normalizeApplicationPath))) {
        const match = totals.get(path)
        if (!match) continue
        count += match.count
        last = Math.max(last, match.last)
      }
      return { app, count, last }
    })
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || b.last - a.last)
    .map((item) => item.app)
}
