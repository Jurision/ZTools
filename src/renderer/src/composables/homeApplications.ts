import { mixedApplicationMatch, mixedApplicationTerms } from '@shared/applicationTerms'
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
  return usageScores(apps, usage)
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || b.last - a.last)
    .map((item) => item.app)
}

/**
 * Aggregate alternate launch paths once, sharing history with home applications.
 * @param apps Canonical results.
 * @param usage Local history.
 * @returns One score per input, preserving order.
 */
function usageScores<T extends ApplicationIdentity>(apps: T[], usage: AppUsage[]) {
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
  return apps.map((app) => {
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
}

/**
 * Preserve provider positions and match tiers. A previous selection wins only inside its tier.
 * @param results Deduplicated visible results from either search engine.
 * @param query Typed input.
 * @param usage Local aggregate history, never sent to a provider.
 * @param preferred Last selected command for this exact query.
 * @param now Testable local clock in milliseconds.
 * @returns A stable ordering of just the application positions.
 */
export function rankApplications<
  T extends ApplicationIdentity & { type?: string; subType?: string }
>(
  results: T[],
  query: string,
  usage: AppUsage[] = [],
  preferred?: { path: string; name: string },
  now = Date.now()
) {
  const key = query.trim().toLowerCase()
  const eligible = (item: T) =>
    item.type === 'app' || (item.type === 'direct' && item.subType === 'app')
  const apps = results.filter(eligible)
  if (!key || apps.length < 2) return results
  const ordered = usageScores(apps, usage)
    .map(({ app, count, last }) => {
      const names = [app.name, ...(app.aliases || [])].map((n) => n.toLowerCase())
      const tier = names.includes(key)
        ? 3
        : names.some((n) => n.startsWith(key))
          ? 2
          : names.some(
                (n) =>
                  n.split(/[\s._-]+/).includes(key) ||
                  (key.length >= 4 && mixedApplicationMatch(mixedApplicationTerms(n), key))
              )
            ? 1.75
            : names.some((n) => n.split(/[\s._-]+/).some((word) => word.startsWith(key)))
              ? 1.5
              : names.some((n) => n.includes(key))
                ? 1
                : 0
      const selected =
        preferred &&
        normalizeApplicationPath(app.path) === normalizeApplicationPath(preferred.path) &&
        names.includes(preferred.name.toLowerCase())
      const score =
        (selected ? 20 : 0) +
        Math.min(8, Math.log2(count + 1)) +
        (last ? 4 / (1 + Math.max(0, now - last) / 604800000) : 0)
      return { app, tier, score }
    })
    .sort((a, b) => b.tier - a.tier || b.score - a.score)
  let index = 0
  return results.map((item) => (eligible(item) ? ordered[index++].app : item))
}
