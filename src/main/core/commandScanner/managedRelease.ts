import { readFileSync, realpathSync } from 'node:fs'
import { win32 } from 'node:path'
import {
  normalizeApplicationPath as key,
  type ApplicationIdentity
} from '@shared/applicationIdentity'

export interface ManagedRelease {
  current: string
  retired: Set<string>
  links: Set<string>
  aliases: Map<string, boolean>
}

const releasePath = /^[a-z]:\\.+\\\.local-work\\releases\\\d{8}-\d{6}\\win-unpacked\\[^\\]+\.exe$/i

/**
 * Only the managed host itself may redirect old routes. A staged test, a separate
 * installation and a manually launched rollback must not inherit another host's state.
 * @param executable Actual process executable.
 * @param state Activation receipt from the managed release root.
 * @returns Verified current path and normalized history, or undefined on mismatched data.
 */
export function managedRelease(executable: string, state: unknown): ManagedRelease | undefined {
  if (!releasePath.test(executable) || !state || typeof state !== 'object') return
  const { releaseExe, retiredExecutables, managedLinks } = state as Record<string, unknown>
  if (
    typeof releaseExe !== 'string' ||
    key(releaseExe) !== key(executable) ||
    !Array.isArray(retiredExecutables) ||
    !Array.isArray(managedLinks)
  )
    return
  const retired = new Set<string>(),
    links = new Set<string>()
  for (const path of retiredExecutables) {
    if (
      typeof path === 'string' &&
      releasePath.test(path) &&
      key(path) !== key(executable) &&
      win32.basename(key(path)) === win32.basename(key(executable))
    )
      retired.add(key(path))
  }
  for (const path of managedLinks)
    if (typeof path === 'string' && /\.lnk$/i.test(path)) links.add(key(path))
  return { current: executable, retired, links, aliases: new Map() }
}

/**
 * Read one small local receipt once at process startup, never scan backup directories in the app.
 * @returns An optional activation scope. Missing metadata leaves independent installations intact.
 */
function readRunningRelease(): ManagedRelease | undefined {
  const exe = process.execPath
  if (
    process.platform !== 'win32' ||
    process.env.ZTOOLS_BACKGROUND_TEST === '1' ||
    !releasePath.test(exe)
  )
    return
  try {
    const receipt = win32.resolve(win32.dirname(exe), '../../..', 'active-release.json')
    return managedRelease(exe, JSON.parse(readFileSync(receipt, 'utf8').replace(/^\uFEFF/, '')))
  } catch {
    return undefined
  }
}
export const runningRelease = readRunningRelease()

/**
 * Confirm a migrated junction only for an already retired build. Matching timestamps
 * alone are insufficient. Avoid probing the filesystem on subsequent cache reads.
 * @param target Candidate private executable.
 * @param host Verified local activation state.
 * @returns Whether the target belongs to this release history.
 */
function isRetired(target: string, host: ManagedRelease): boolean {
  const path = key(target)
  if (host.retired.has(path)) return true
  if (!releasePath.test(path)) return false
  const cached = host.aliases.get(path)
  if (cached !== undefined) return cached
  const suffix = path.slice(path.lastIndexOf('\\.local-work\\'))
  let match = false
  for (const previous of host.retired) {
    if (!previous.endsWith(suffix)) continue
    try {
      const actual = key(realpathSync.native(target))
      if (actual === previous || actual === key(realpathSync.native(previous))) {
        match = true
        break
      }
    } catch {
      /* Unavailable historical paths are not proof of identity. */
    }
  }
  host.aliases.set(path, match)
  return match
}

/**
 * Merge only default private launchers of previously active releases. Preserve explicitly
 * created shortcuts, different arguments, elevated modes and independent installations.
 * @param rows Authoritative launchers or previous search cache.
 * @param host Verified active release, absent for normal installed or development builds.
 * @param initial During cold reads the new shell link may not have been scanned yet.
 * @returns A single live destination plus retained prior paths for usage and date matching.
 */
export function projectManagedRelease<T extends ApplicationIdentity>(
  rows: T[],
  host: ManagedRelease | undefined,
  initial = false
): T[] {
  if (!host?.retired.size) return rows
  const current = key(host.current)
  const candidates = rows.filter(
    (row) =>
      row.targetPath &&
      /[\\/]([a-f0-9]{64})\.lnk$/i.test(row.path) &&
      row.launchSignature === 'default' &&
      (!row.argumentSignature || row.argumentSignature === 'default') &&
      !row.runAsAdmin &&
      !row.installationIdentity &&
      !row.webApplicationIdentity &&
      !row.launchVariants?.length &&
      (current === key(row.targetPath) || isRetired(row.targetPath, host))
  )
  const live = candidates.find((row) => key(row.targetPath!) === current)
  if (!live && !initial) return rows
  const old = candidates.filter(
    (row) =>
      key(row.targetPath!) !== current &&
      (row.sourcePaths || []).every(
        (path) => key(path) === key(row.path) || (initial && host.links.has(key(path)))
      )
  )
  if (!old.length) return rows
  // Use the running executable only for the first paint. Never launch a cached old shortcut.
  const base =
    live ?? old.find((row) => row.sourcePaths?.some((p) => host.links.has(key(p)))) ?? old[0]
  const active = live
    ? { ...live }
    : { ...base, path: host.current, targetPath: host.current, sourcePaths: [...host.links] }
  const prior = new Set(active.previousLaunchPaths)
  const retired = new Set(old)
  for (const row of old) {
    prior.add(row.path)
    for (const path of row.previousLaunchPaths || []) prior.add(path)
    if (row.installedAtMs && (!active.installedAtMs || row.installedAtMs < active.installedAtMs))
      active.installedAtMs = row.installedAtMs
  }
  if (!active.installedAtMs) active.unknownOriginalDate = true
  prior.delete(active.path)
  active.previousLaunchPaths = [...prior]
  return rows
    .filter((row) => row === base || !retired.has(row))
    .map((row) => (row === base ? active : row))
}
