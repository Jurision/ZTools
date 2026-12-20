import { createHash } from 'node:crypto'
import {
  applicationResultKey,
  normalizeApplicationPath,
  type ApplicationIdentity,
  type InstallActivity
} from '@shared/applicationIdentity'
import { hasSharedHost, primaryApplications } from '@shared/recentInstallations'
import { releaseKey } from './releaseCopies'

export const INSTALL_HISTORY_KEY = 'application-install-history-v1'
type Scope = 'all' | 'store' | 'native'

interface InstallRecord extends InstallActivity {
  keys: string[]
  store: boolean
  component?: boolean
  registryOnly?: boolean
  missing?: number
  removed?: number
  /** Oldest plausible date for an addition, used only when backfilling a day-only date. */
  after?: number
}

export interface InstallHistory {
  format: 1
  native: number
  store: number
  records: InstallRecord[]
}

interface ScanOptions {
  now: number
  scope?: Scope
  packages?: string[]
  replay?: boolean
  priorPresence?: Map<string, number>
}

const removalGrace = 2 * 60_000
const maxAbsent = 180 * 86_400_000

/**
 * Keep launch paths, package names and argument digests out of the long-lived event table.
 * @param text Identity to compare across scans.
 * @returns A fixed-length, local-only fingerprint.
 */
function fingerprint(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * Match independent hosted destinations before versioned releases or ordinary targets.
 * @param app Current application or a cached historical entry.
 * @returns Ordered identity alternatives. Nonunique alternatives cannot claim an installation.
 */
function keysFor(app: ApplicationIdentity): string[] {
  const route = normalizeApplicationPath(app.path)
  if (route.startsWith('uwp:')) return [fingerprint(route.toLowerCase())]
  const keys = new Set<string>()
  const target = normalizeApplicationPath(app.targetPath || app.path)
  const hosted = hasSharedHost(app)
  if (app.webApplicationIdentity) keys.add('web:' + app.webApplicationIdentity)
  if (app.applicationId || !hosted || app.argumentSignature)
    keys.add('app:' + applicationResultKey(app))
  if (!hosted) {
    const family = releaseKey(app, true)
    if (family) keys.add('family:' + family)
    if (target.endsWith('.exe')) keys.add('exe:' + target)
    if (app.installationIdentity) keys.add('registration:' + app.installationIdentity)
  }
  // Private links survive desktop shortcut deletion. A hosted target alone is not an identity.
  if (route.endsWith('.lnk') || !keys.size) keys.add('route:' + route)
  return Array.from(keys, fingerprint)
}

/**
 * Omit keys shared by multiple components, editions or launch destinations.
 * @param items Inventory records or keyed scan entries.
 * @returns Unique lookup, with ambiguous aliases explicitly disabled.
 */
function indexKeys<T extends { keys: string[] }>(items: T[]): Map<string, T | null> {
  const index = new Map<string, T | null>()
  for (const item of items) {
    for (const key of item.keys) index.set(key, index.has(key) ? null : item)
  }
  return index
}

/**
 * Read package versions without launching another PowerShell scan. A full package name
 * identifies a package family even across architecture/resource updates.
 * @param packages Full names from the existing Windows inventory.
 * @returns Unique version per family. Conflicting versions are left unknown.
 */
function packageVersions(packages: string[] = []): Map<string, string | undefined> {
  const versions = new Map<string, string | undefined>()
  for (const name of packages) {
    const match = /^([^_]+)_(\d+(?:\.\d+){3})_[^_]+_[^_]*_([^_]+)$/.exec(name)
    if (!match) continue
    const family = (match[1] + '_' + match[3]).toLowerCase()
    versions.set(
      family,
      versions.has(family) && versions.get(family) !== match[2] ? undefined : match[2]
    )
  }
  return versions
}

/**
 * Select a product version without inheriting the host's browser/emulator version.
 * @param app Current destination.
 * @param packages Version index for Store applications.
 * @returns Comparable version or undefined when there is no independent evidence.
 */
function versionOf(
  app: ApplicationIdentity,
  packages: Map<string, string | undefined>
): string | undefined {
  if (app.path.startsWith('uwp:'))
    return packages.get(app.path.slice(4).split('!')[0].toLowerCase())
  if (hasSharedHost(app) && !app.applicationId?.startsWith('["androws",')) return
  // PE product versions and installer DisplayVersion values often describe different builds.
  const raw = (app.targetVersion || app.installVersion || '').trim().replace(/,\s*/g, '.')
  return raw && raw.length <= 128 && !/^0(?:\.0)*$/.test(raw) ? raw : undefined
}

/**
 * Ignore cosmetic metadata, a v prefix and equivalent trailing zero segments.
 * @param version A Windows version string or package version.
 * @returns A comparison-only key. The tooltip keeps the original version text.
 */
function comparable(version: string): string {
  return version
    .trim()
    .toLowerCase()
    .replace(/^v(?=\d)/, '')
    .replace(/(?:\+[\da-z.-]+|\s+sha:.*)$/i, '')
    .replace(/(?:\.0+)+$/, '')
}

/**
 * Compare calendar dates in the user's time zone, including on daylight-saving transitions.
 * @param time A local observation timestamp.
 * @returns Local midnight for that day.
 */
function day(time: number): number {
  return new Date(time).setHours(0, 0, 0, 0)
}

/**
 * Safely reject malformed local metadata. A damaged installation view must never block search.
 * @param value Database document or an explicitly provided local migration seed.
 * @returns Whether the document contains bounded, usable history.
 */
export function isInstallHistory(value: unknown): value is InstallHistory {
  const data = value as InstallHistory | null
  return (
    data?.format === 1 &&
    Number.isFinite(data.native) &&
    Number.isFinite(data.store) &&
    Array.isArray(data.records) &&
    data.records.length <= 50_000 &&
    data.records.every(
      (record) =>
        record &&
        typeof record.store === 'boolean' &&
        Array.isArray(record.keys) &&
        record.keys.length > 0 &&
        record.keys.length <= 12 &&
        record.keys.every((key) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)) &&
        [
          record.installed,
          record.estimated,
          record.detected,
          record.after,
          record.updated,
          record.removed,
          record.missing
        ].every((t) => t === undefined || (Number.isFinite(t) && t > 0 && t <= 8.64e15)) &&
        [record.component, record.registryOnly, record.reinstalled].every(
          (value) => value === undefined || typeof value === 'boolean'
        ) &&
        [record.version, record.from].every(
          (v) => v === undefined || (typeof v === 'string' && v.length <= 128)
        )
    )
  )
}

/**
 * Record an authoritative scan. A baseline only records presence. Failed or partial sources
 * must not be passed here. A temporary disappearance is not evidence of reinstallation.
 * @param previous Last local journal, or undefined for a new device.
 * @param apps Only the completed part of the inventory will be compared.
 * @param options Clock, scope and package metadata for this scan.
 * @returns A new device-only history with removal tombstones and latest version transitions.
 */
export function advanceInstallHistory(
  previous: InstallHistory | undefined,
  apps: ApplicationIdentity[],
  options: ScanOptions
): InstallHistory {
  const { now, scope = 'all', replay = false } = options
  const versions = packageVersions(options.packages)
  const records: InstallRecord[] = []
  const prior = previous?.records || []
  const oldIndex = indexKeys(prior)
  const live = apps
    .filter((app) => scope === 'all' || app.path.startsWith('uwp:') === (scope === 'store'))
    .map((app) => ({ app, keys: keysFor(app) }))
  // Keep the ownership decision for older caches, which lack per-application suite fields.
  // Store only an exclusion flag. Executable names and registration paths stay out of the journal.
  const primary = new Set(
    primaryApplications(live.map((item) => item.app).filter((app) => app.installOwner))
  )
  const current = indexKeys(live)
  const consumed = new Set<InstallRecord>()
  for (const item of live) {
    const { app, keys } = item
    const store = app.path.startsWith('uwp:')
    const last = (store ? previous?.store : previous?.native) || 0
    const version = versionOf(app, versions)
    const registryOnly = !!version && !store && !app.targetVersion
    // An active exact route takes precedence over fallback families including retired links.
    const candidates = keys.filter((key) => current.get(key) === item)
    for (const path of app.previousLaunchPaths || []) {
      const key = fingerprint('route:' + normalizeApplicationPath(path))
      if (!current.has(key)) candidates.push(key)
    }
    const priorRecord = candidates
      .map((key) => oldIndex.get(key))
      .find(
        (record): record is InstallRecord =>
          !!record &&
          !consumed.has(record) &&
          record.store === store &&
          !record.keys.some(
            (key) =>
              key !== keys[0] && current.get(key)?.keys[0] === key && current.get(key) !== item
          )
      )
    if (priorRecord) consumed.add(priorRecord)
    const date =
      !hasSharedHost(app) && app.installedAtMs && app.installedAtMs > 0 && app.installedAtMs <= now
        ? app.installedAtMs
        : undefined
    const reinstalled =
      !!priorRecord?.removed &&
      !replay &&
      (store || !date || day(date) >= day(priorRecord.missing!))
    const event: InstallRecord =
      priorRecord && !reinstalled ? { ...priorRecord, keys } : { keys, store }
    delete event.missing
    delete event.removed
    if (app.installComponent || (app.installOwner && !primary.has(app))) event.component = true
    else if (app.installOwner && !store) delete event.component
    if (!priorRecord || reinstalled) {
      // Date changes alone are never a new install. Registry dates preceding the last
      // inventory and newly discovered retired shortcuts are pre-existing applications.
      const lower = reinstalled ? priorRecord!.missing! : last
      if (
        lower &&
        (!date || day(date) >= day(lower)) &&
        (reinstalled || (!app.unknownOriginalDate && !app.previousLaunchPaths?.length))
      ) {
        event.detected = now
        event.after = lower
        if (reinstalled) event.reinstalled = true
      }
    } else if (
      version &&
      event.version &&
      !!event.registryOnly === registryOnly &&
      comparable(version) !== comparable(event.version)
    ) {
      event.from = event.version
      event.updated = now
    }
    // Previously filtered shortcuts can arrive with a synthetic cache timestamp.
    // Two independent earlier artifacts can disprove an observation, never date an install.
    const existedBy = options.priorPresence?.get(app.path)
    if (
      existedBy &&
      event.after &&
      event.detected &&
      !store &&
      !app.installOwner &&
      !event.estimated &&
      !event.reinstalled &&
      !hasSharedHost(app) &&
      (!event.installed || event.installed === day(event.detected)) &&
      day(existedBy) < day(event.after)
    ) {
      delete event.detected
      delete event.installed
      delete event.after
    }
    // A date recovered later can only narrow the original observation window, never move
    // an old application forward to a patch date.
    if (
      event.detected &&
      !event.installed &&
      event.after &&
      date &&
      day(date) >= day(event.after) &&
      day(date) <= day(event.detected)
    )
      event.installed = day(date)
    if (
      event.detected &&
      event.after &&
      app.installEvidenceMs &&
      app.installEvidenceMs > 0 &&
      app.installEvidenceMs <= event.detected
    ) {
      if (
        app.installEvidenceMs >= event.after &&
        (!event.installed || day(app.installEvidenceMs) === day(event.installed))
      ) {
        event.estimated = app.installEvidenceMs
      } else if (!event.installed && app.installEvidenceMs < event.after && !reinstalled) {
        // An app-specific directory predating its first observation is evidence against promotion.
        delete event.detected
        delete event.after
      }
    }
    // Repair observation-only events from older scanners too. Temporary index gaps
    // could look like a reinstall of the same file. Never overwrite dated evidence.
    if (
      event.detected &&
      event.after &&
      !event.installed &&
      !event.estimated &&
      !store &&
      !app.installOwner &&
      'portableStamp' in app &&
      typeof app.portableStamp === 'string'
    ) {
      const born = Date.parse(app.portableStamp)
      if (born > 0 && born < event.after) {
        delete event.detected
        delete event.after
        delete event.reinstalled
      }
    }
    if (version) {
      event.version = version
      event.registryOnly = registryOnly
    }
    records.push(event)
  }
  for (const old of prior) {
    if (consumed.has(old)) continue
    if (scope !== 'all' && old.store !== (scope === 'store')) {
      records.push(old)
      continue
    }
    // Avoid counting scan failures, transient update gaps or gaps in archived snapshots.
    const missing = old.missing || now
    if (now - missing > maxAbsent) continue
    const retained = { ...old, missing }
    if (!replay && !retained.removed && now - missing >= removalGrace) retained.removed = now
    records.push(retained)
  }
  return {
    format: 1,
    records,
    native: scope === 'store' ? previous?.native || 0 : now,
    store: scope === 'native' ? previous?.store || 0 : now
  }
}

/**
 * Project only a matched event summary, not the local history or its identity keys, to the UI.
 * @param apps Actual launchable entries.
 * @param history Verified local installation history.
 * @returns Copies with independent installation/update dates. Unknown entries remain searchable.
 */
export function applyInstallHistory<T extends ApplicationIdentity>(
  apps: T[],
  history?: InstallHistory
): T[] {
  const index = indexKeys(history?.records.filter((r) => !r.missing) || [])
  const candidates = apps.map((app) => ({ app, keys: keysFor(app) }))
  const current = indexKeys(candidates)
  // During a partial scan two parallel installs may still share the old registration key.
  // Only a unique live entry can inherit an older installation's event.
  return candidates.map((item) => {
    const { app, keys } = item
    const record = keys
      .filter((key) => current.get(key) === item)
      .map((key) => index.get(key))
      .find(Boolean)
    const installActivity: InstallActivity = {}
    if (record) {
      const { installed, estimated, detected, updated, reinstalled, version, from } = record
      Object.assign(installActivity, {
        installed,
        estimated,
        detected,
        updated,
        reinstalled,
        version,
        from
      })
    }
    return { ...app, ...(record?.component ? { installComponent: true } : {}), installActivity }
  })
}
