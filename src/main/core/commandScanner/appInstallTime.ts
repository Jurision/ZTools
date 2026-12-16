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
  if (!/\.exe$/i.test(target) || app.webApplicationIdentity) return undefined
  const value = registrationForTarget(target, registrations)?.installDate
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
 * Keep the original date across rescans and updates. Only infer first discovery after a baseline.
 * @param scanned Newly enumerated entries, including partial or Store-only additions.
 * @param previous Previous application cache.
 * @param hasBaseline Whether the first inventory with date support has completed.
 * @returns Entries with known installation or discovery times.
 */
export function withInstallTimes<T extends ApplicationIdentity>(
  scanned: T[],
  previous: ApplicationIdentity[],
  hasBaseline: boolean
): T[] {
  const byIdentity = new Map(previous.map((app) => [applicationResultKey(app), app]))
  const byPath = new Map<string, ApplicationIdentity>()
  for (const app of previous) {
    for (const path of [app.path, ...(app.sourcePaths || [])])
      byPath.set(normalizeApplicationPath(path), app)
  }
  const now = Date.now()
  return scanned.map((app) => {
    const known =
      byIdentity.get(applicationResultKey(app)) ?? byPath.get(normalizeApplicationPath(app.path))
    // Carry the original discovery time across upgrades and rollbacks of a retained route.
    const previousDates = (app.previousLaunchPaths || [])
      .map((p) => byPath.get(normalizeApplicationPath(p))?.installedAtMs)
      .filter((date): date is number => !!date)
    const prior = previousDates.length
      ? Math.min(...previousDates, known?.installedAtMs ?? Infinity)
      : known?.installedAtMs
    const installedAtMs = prior ?? app.installedAtMs ?? (hasBaseline && !known ? now : undefined)
    return installedAtMs ? { ...app, installedAtMs } : app
  })
}
