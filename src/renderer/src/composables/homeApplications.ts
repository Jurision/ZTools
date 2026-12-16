import { normalizeApplicationPath, type ApplicationIdentity } from '@shared/applicationIdentity'

export interface AppUsage {
  path: string
  type: string
  useCount: number
  lastUsed: number
}

/**
 * Rank only installed, visible apps, combining usage of aliases and alternate launch paths.
 * @param apps Canonical applications filtered by the user's search exclusions.
 * @param usage Local command usage, independent of the recent history list.
 * @returns Used applications in descending frequency, breaking ties by last launch.
 */
export function frequentlyUsedApps<T extends ApplicationIdentity>(
  apps: T[],
  usage: AppUsage[]
): T[] {
  const totals = new Map<string, { count: number; last: number }>()
  for (const item of usage) {
    if (item.type === 'plugin' || !item.path || !(item.useCount > 0)) continue
    const key = normalizeApplicationPath(item.path)
    const total = totals.get(key) || { count: 0, last: 0 }
    total.count += item.useCount
    total.last = Math.max(total.last, item.lastUsed || 0)
    totals.set(key, total)
  }
  return apps
    .map((app) => {
      const paths = [
        app.path,
        ...(app.sourcePaths || []),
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
