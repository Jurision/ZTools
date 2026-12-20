import { stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import { normalizeApplicationPath as key } from '@shared/applicationIdentity'
import type { Command } from './types'
import type { AndroidInstallation } from './installedLaunchers'

type Availability = 'present' | 'missing' | 'unknown'
export interface PresenceSources {
  android: () => Promise<AndroidInstallation[]>
  packages: () => string[]
  executable?: (path: string) => Promise<Availability>
}

/**
 * Compare the destination package, never the shared emulator executable or the display label.
 * @param app Catalog entry with its scanner-issued identity.
 * @returns Engine and package, or undefined for other launchers.
 */
export function androidIdentity(app: Command): [string, string] | undefined {
  if (typeof app.applicationId !== 'string' || !app.applicationId.startsWith('["androws",')) return
  try {
    const [provider, , engine, pkg] = JSON.parse(app.applicationId)
    if (provider === 'androws' && typeof engine === 'string' && typeof pkg === 'string' && pkg)
      return [engine, pkg]
  } catch {
    /* Older malformed identities cannot prove a removal. */
  }
  return undefined
}

/**
 * A missing shortcut is not a missing installation. Only check local executable targets.
 * @param file Absolute Windows executable path.
 * @returns Unknown for disconnected volumes, access failures and non-file routes.
 */
async function executableState(file: string): Promise<Availability> {
  try {
    return (await stat(file)).isFile() ? 'present' : 'unknown'
  } catch (error: any) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return 'unknown'
    // An unplugged disk can also report ENOENT for every program on it.
    try {
      return (await stat(win32.parse(file).root)).isDirectory() ? 'missing' : 'unknown'
    } catch {
      return 'unknown'
    }
  }
}

/**
 * Check one batch against live sources. An unavailable source is never evidence of removal.
 * @param rows Only routes affected by an event, or the one being launched.
 * @param sources Provider adapters shared by launch checks and file notifications.
 * @returns State keyed by the retained route, including unknown on inconclusive reads.
 */
export async function inspectRoutes(
  rows: Command[],
  sources: PresenceSources
): Promise<Map<string, Availability>> {
  let android: Map<string, Availability> | null | undefined
  let families: Set<string> | null | undefined
  const result = new Map<string, Availability>()
  const files = new Map<string, Promise<Availability>>()
  for (const row of rows) {
    const route = key(row.path)
    const target = key(row.targetPath || row.path)
    const identity = androidIdentity(row)
    let state: Availability = 'unknown'
    try {
      if (identity) {
        // Index the provider once per burst. A partial or malformed read is inconclusive.
        if (android === undefined) {
          android = null
          const inventory = await sources.android()
          if (
            inventory.length <= 5000 &&
            inventory.every(
              (x) =>
                typeof x?.package_name === 'string' &&
                !!x.package_name &&
                typeof x.engine_name === 'string' &&
                !!x.engine_name &&
                Number.isInteger(x.state)
            )
          ) {
            android = new Map()
            for (const x of inventory) {
              const id = JSON.stringify([x.engine_name, x.package_name])
              if (x.state === 1003) android.set(id, 'present')
              else if (x.state !== 2003 && android.get(id) !== 'present') android.set(id, 'unknown')
            }
          }
        }
        if (android) state = android.get(JSON.stringify(identity)) ?? 'missing'
      } else if (/^uwp:[^!]+_[^!]+!/i.test(route)) {
        // A version replacement can remove the old full name while retaining the family.
        if (families === undefined) {
          families = null
          const all = sources
            .packages()
            .map((n) => /^([^_]+)_\d+(?:\.\d+){3}_[^_]+_[^_]*_([^_]+)$/.exec(n))
          if (all.length && all.every(Boolean))
            families = new Set(all.map((m) => (m![1] + '_' + m![2]).toLowerCase()))
        }
        if (families)
          state = families.has(route.slice(4).split('!')[0].toLowerCase()) ? 'present' : 'missing'
      }
      if (state !== 'missing' && /^[a-z]:\\.+\.exe$/i.test(target) && !route.startsWith('uwp:')) {
        let probe = files.get(target)
        if (!probe) {
          probe = (sources.executable || executableState)(target)
          files.set(target, probe)
        }
        const exists = await probe
        if (!identity || exists === 'missing') state = exists
      }
    } catch {
      /* Keep a working entry during a provider update, IO error or locked database. */
    }
    result.set(route, state)
  }
  return result
}

/**
 * Match private routes, shell sources and renamed portable directories without label matching.
 * @param row A current catalog entry.
 * @param changes Normalized paths in this notification burst.
 * @returns Whether the entry needs live validation.
 */
export function affectedBy(row: Command, changes: Set<string>): boolean {
  for (const value of [row.path, row.targetPath, ...(row.sourcePaths || [])]) {
    if (!value) continue
    let part = key(value)
    if (changes.has(part)) return true
    if (!/^[a-z]:\\/i.test(part)) continue
    while (part.length > 3) {
      part = win32.dirname(part)
      if (changes.has(part)) return true
    }
  }
  return false
}

/** A transient visibility filter. It never edits favorites, usage data or installation history. */
export class RouteAvailability {
  private missing = new Set<string>()
  private pending = new Map<string, symbol>()

  /**
   * Apply a newer observation only if an older worker has not been superseded.
   * @param rows Affected application records.
   * @param sources Live metadata adapters.
   * @returns Publication changes and the live decision for an individual launch.
   */
  async check(rows: Command[], sources: PresenceSources) {
    const ticket = Symbol()
    for (const row of rows) this.pending.set(key(row.path), ticket)
    const states = await inspectRoutes(rows, sources)
    let changed = false
    for (const [path, state] of states) {
      if (this.pending.get(path) !== ticket) continue
      this.pending.delete(path)
      if (state === 'unknown') continue
      if (state === 'missing' && !this.missing.has(path)) {
        this.missing.add(path)
        changed = true
      } else if (state === 'present' && this.missing.delete(path)) changed = true
    }
    return {
      changed,
      unavailable:
        rows.length === 1 &&
        (states.get(key(rows[0].path)) === 'missing' || this.blocked(rows[0].path))
    }
  }

  /**
   * Check an exact route before launch or publication.
   * @param path Requested application path.
   * @returns True only for a confirmed unavailable destination.
   */
  blocked(path: string): boolean {
    return this.missing.has(key(path))
  }

  /**
   * Discard obsolete observations after publication and recheck returning destinations.
   * @param catalog Latest unfiltered application inventory.
   * @param sources Live metadata adapters.
   * @returns Completion of any targeted reinstall checks.
   */
  async reconcile(catalog: Command[], sources: PresenceSources): Promise<void> {
    if (!this.missing.size && !this.pending.size) return
    const live = new Set(catalog.map((a) => key(a.path)))
    for (const path of this.pending.keys()) if (!live.has(path)) this.pending.delete(path)
    for (const path of this.missing) if (!live.has(path)) this.missing.delete(path)
    const returning = catalog.filter((a) => this.blocked(a.path))
    if (returning.length) await this.check(returning, sources)
  }
}
