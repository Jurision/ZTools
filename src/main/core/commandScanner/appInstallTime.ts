import { hasSharedHost } from '@shared/recentInstallations'
import { releaseKey } from './releaseCopies'
import {
  applicationResultKey,
  normalizeApplicationPath,
  type ApplicationIdentity
} from '@shared/applicationIdentity'
import {
  registrationForTarget,
  type ApplicationRegistration
} from '@shared/applicationInstallation'

/**
 * Read the Windows local calendar date only for an unambiguous installation.
 * @param app Scanned application with a resolved target where available.
 * @param registrations Current Windows uninstall registrations.
 * @returns Local midnight for a valid nonfuture install date, otherwise undefined.
 */
export function registeredInstallTime(
  app: ApplicationIdentity,
  registrations: ApplicationRegistration[]
): number | undefined {
  const target = app.targetPath || app.path
  if (!/\.exe$/i.test(target) || hasSharedHost(app)) return undefined
  return parseInstallDay(registrationForTarget(target, registrations)?.installDate)
}

/**
 * Check an installer-provided day before using it as evidence.
 * @param value Local calendar date recorded by the installer.
 * @returns Local midnight or undefined for an invalid or future date.
 */
export function parseInstallDay(value?: string): number | undefined {
  if (!value || !/^\d{8}$/.test(value)) return undefined
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(4, 6))
  const day = Number(value.slice(6))
  const date = new Date(year, month - 1, day)
  if (
    year < 1980 ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getTime() > Date.now()
  )
    return undefined
  return date.getTime()
}

/**
 * Index only unambiguous release families; two live versions must not inherit each other's dates.
 * @param items One inventory snapshot.
 * @returns Prior component or null where independent installations coexist.
 */
function uniqueReleases(items: ApplicationIdentity[]): Map<string, ApplicationIdentity | null> {
  const result = new Map<string, ApplicationIdentity | null>()
  for (const item of items) {
    const key = releaseKey(item, true)
    if (key) result.set(key, result.has(key) ? null : item)
  }
  return result
}

/**
 * Preserve original dates and usage routes across upgrades. Only a new entry in an established
 * inventory may use its first discovery as an estimate. Unknown dates stay unknown on updates.
 * @param scanned Currently enumerated entries.
 * @param previous Previous application cache, including retained shortcuts.
 * @param hasBaseline Whether a previous inventory was available.
 * @param complete Whether the entire Windows inventory can be compared across releases.
 * @returns Entries with reconciled dates and prior launch paths.
 */
export function withInstallTimes<T extends ApplicationIdentity>(
  scanned: T[],
  previous: ApplicationIdentity[],
  hasBaseline: boolean,
  complete = true
): T[] {
  const byIdentity = new Map(previous.map((app) => [applicationResultKey(app), app]))
  const byPath = new Map<string, ApplicationIdentity>()
  for (const app of previous) {
    for (const path of [app.path, ...(app.sourcePaths || [])])
      byPath.set(normalizeApplicationPath(path), app)
  }
  const previousFamilies = complete ? uniqueReleases(previous) : undefined
  const currentFamilies = complete ? uniqueReleases(scanned) : undefined
  const now = Date.now()
  return scanned.map((app) => {
    // The old binary may already be gone, so the current scan alone cannot always fold it.
    const key = complete ? releaseKey(app, true) : undefined
    const priorRelease =
      key && currentFamilies?.get(key) === app ? previousFamilies?.get(key) : undefined
    const known =
      byIdentity.get(applicationResultKey(app)) ??
      byPath.get(normalizeApplicationPath(app.path)) ??
      priorRelease
    const retired = new Set([
      ...(known?.previousLaunchPaths || []),
      ...(app.previousLaunchPaths || [])
    ])
    if (known && known === priorRelease && known.path !== app.path) retired.add(known.path)
    retired.delete(app.path)

    // Do not use a replacement's registry write time when its predecessor had no known date.
    const priorDates = [
      known?.installedAtMs,
      ...[...retired].map((path) => byPath.get(normalizeApplicationPath(path))?.installedAtMs)
    ].filter((value): value is number => !!value)
    const updated =
      retired.size > 0 ||
      app.unknownOriginalDate ||
      known?.unknownOriginalDate ||
      (known?.targetVersion && app.targetVersion && known.targetVersion !== app.targetVersion)
    const result = { ...app }
    if (retired.size) result.previousLaunchPaths = [...retired]
    if (priorDates.length) {
      delete result.unknownOriginalDate
      result.installedAtMs = Math.min(...priorDates)
    } else if (updated) {
      delete result.installedAtMs
      result.unknownOriginalDate = true
    } else if (!app.installedAtMs && hasBaseline && !known) {
      result.installedAtMs = now
    }
    return result
  })
}
