import { randomBytes, createCipheriv, createDecipheriv, scrypt } from 'node:crypto'
import { promisify } from 'node:util'
import { normalizeQuickSearchSettings } from '@shared/quickSearchSettings'
import { normalizeSearchSources } from '@shared/searchSources'
import { normalizeFileSearchSettings } from '@shared/fileSearch'
import { wheelSettings } from '@shared/wheelSettings'
import { mouseKey, mousePrefs } from '@shared/mouseControls'
import { appKey, wheelProfiles } from './panelWheel'

interface Store {
  dbGet(key: string): unknown
  dbPut(key: string, value: unknown): { ok?: boolean }
  dbRemove(key: string): unknown
}
const general = [
  'hotkey',
  'localAppSearch',
  'searchMode',
  'quickSearch',
  'searchSources',
  'fileSearch',
  'recentRows',
  'installedRows',
  'frequentRows',
  'pinnedRows',
  'installDays',
  'showAppUpdates',
  'superPanelEnabled',
  'superPanelMouseButton',
  'superPanelLongPressMs',
  'superPanelBlockedApps',
  'wakeupBlacklist',
  'ignoreHotkeysOnFullscreen',
  'superPanelTranslateEnabled'
]
const portable = ['roots', 'enabled', 'launchers', 'hideTools', 'ignored', 'accepted']
const lists = [
  'super-panel-pinned',
  'super-panel-wheel-v1',
  'global-shortcuts',
  'app-shortcuts',
  'pinned-commands',
  'disable-commands'
]
const fields = [
  mouseKey,
  'settings-general',
  'portable-discovery-v1',
  'super-panel-app-layouts-v1',
  'super-panel-wheel-profiles-v1',
  'super-panel-wheel-settings',
  'super-panel-window-size',
  'command-aliases',
  ...lists
]
const magic = Buffer.from('ZToolsCfg1')
export const maxSize = 24 * 1024 * 1024
type Dict = Record<string, unknown>
const object = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v)
const pick = (data: Dict, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => Object.hasOwn(data, k)).map((k) => [k, data[k]]))
const invalid = () => {
  throw new Error('配置格式不正确')
}

/**
 * Validate only supported configuration documents; never accept arbitrary storage keys.
 * @param raw Plain object from local storage or an authenticated archive.
 * @returns Whitelisted documents without provider settings, history or discovery timestamps.
 * @throws Error for unsupported document types and malformed shortcuts.
 */
export function selectSettings(raw: Dict): Dict {
  const out: Dict = {}
  for (const key of fields) {
    const value = raw[key]
    if (value == null) continue
    if (lists.includes(key)) {
      if (!Array.isArray(value)) return invalid()
      if (
        key === 'super-panel-wheel-v1' &&
        (value.length < 8 || value.length > 64 || value.length % 8 !== 0)
      )
        return invalid()
      if (key === 'super-panel-pinned' || key === 'super-panel-wheel-v1') {
        const entry = (x: unknown) =>
          object(x) && typeof x.path === 'string' && typeof x.name === 'string'
        if (
          !value.every(
            (x) =>
              entry(x) ||
              (key === 'super-panel-pinned'
                ? object(x) && x.isFolder === true && Array.isArray(x.items) && x.items.every(entry)
                : x === null)
          )
        )
          return invalid()
      }
      out[key] = value
      continue
    }
    if (!object(value)) return invalid()
    if (key === 'settings-general') {
      const data = pick(value, general)
      if (data.quickSearch) data.quickSearch = normalizeQuickSearchSettings(data.quickSearch)
      if (data.searchSources) data.searchSources = normalizeSearchSources(data.searchSources)
      if (data.fileSearch) data.fileSearch = normalizeFileSearchSettings(data.fileSearch)
      for (const k of ['superPanelBlockedApps', 'wakeupBlacklist']) {
        if (k in data && !Array.isArray(data[k])) return invalid()
      }
      out[key] = data
    } else if (key === 'portable-discovery-v1') {
      const data = pick(value, portable)
      for (const k of ['roots', 'accepted', 'ignored'])
        if (k in data && (!Array.isArray(data[k]) || !data[k].every((x) => typeof x === 'string')))
          return invalid()
      out[key] = data
    } else if (key === 'super-panel-app-layouts-v1') {
      for (const [name, profile] of Object.entries(value)) {
        if (
          !name ||
          name !== appKey(name) ||
          !object(profile) ||
          typeof profile.enabled !== 'boolean' ||
          !Array.isArray(profile.items)
        )
          return invalid()
        selectSettings({ 'super-panel-pinned': profile.items })
      }
      out[key] = value
    } else if (key === 'super-panel-wheel-profiles-v1') {
      const profiles = wheelProfiles(value)
      if (Object.keys(profiles).length !== Object.keys(value).length) return invalid()
      for (const slots of Object.values(profiles)) selectSettings({ 'super-panel-wheel-v1': slots })
      out[key] = profiles
    } else if (key === 'super-panel-wheel-settings') out[key] = wheelSettings(value)
    else if (key === mouseKey) out[key] = mousePrefs(value)
    else out[key] = value
  }
  return out
}

/**
 * Collect only settings needed to recreate the launcher layout.
 * @param db Host store.
 * @returns Portable, redacted snapshot.
 */
export function snapshot(db: Store) {
  return selectSettings(Object.fromEntries(fields.map((k) => [k, db.dbGet(k)])))
}

/**
 * Derive a per-file key on the worker pool.
 * @param password Entered locally, never persisted.
 * @param salt Random archive salt.
 * @returns AES key.
 * @throws Error on unsuitable password length.
 */
async function derive(password: string, salt: Buffer) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 256) return invalid()
  return (await promisify(scrypt)(password, salt, 32)) as Buffer
}
/**
 * Encrypt a portable snapshot with authenticated file metadata.
 * @param data Snapshot to export.
 * @param password Local passphrase.
 * @returns Versioned single-file archive.
 * @throws Error for oversized or invalid snapshots.
 */
export async function seal(data: Dict, password: string) {
  const salt = randomBytes(16),
    iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', await derive(password, salt), iv)
  cipher.setAAD(magic)
  const body = Buffer.concat([
    cipher.update(JSON.stringify(selectSettings(data)), 'utf8'),
    cipher.final()
  ])
  const file = Buffer.concat([magic, salt, iv, cipher.getAuthTag(), body])
  if (file.length > maxSize) return invalid()
  return file
}
/**
 * Verify authentication before parsing any data.
 * @param file Selected archive bytes.
 * @param password Entered passphrase.
 * @returns Validated restore plan.
 * @throws Error for malformed or unauthenticated input.
 */
export async function unseal(file: Buffer, password: string) {
  if (
    file.length > maxSize ||
    file.length <= magic.length + 44 ||
    !file.subarray(0, magic.length).equals(magic)
  )
    return invalid()
  const bytes = file.subarray(magic.length)
  const cipher = createDecipheriv(
    'aes-256-gcm',
    await derive(password, bytes.subarray(0, 16)),
    bytes.subarray(16, 28)
  )
  cipher.setAAD(magic)
  cipher.setAuthTag(bytes.subarray(28, 44))
  const plain = Buffer.concat([cipher.update(bytes.subarray(44)), cipher.final()])
  const data = JSON.parse(plain.toString('utf8'), (k, v) =>
    ['constructor', '__proto__', 'prototype'].includes(k) ? invalid() : v
  )
  if (
    !object(data) ||
    !Object.keys(data).length ||
    Object.keys(data).some((k) => !fields.includes(k))
  )
    return invalid()
  return selectSettings(data)
}
/**
 * Apply a complete validated plan synchronously, rolling back earlier writes on failure.
 * @param db Current host store.
 * @param data Authenticated settings.
 * @returns Nothing.
 * @throws Error if a document cannot be saved.
 */
export function restoreSettings(db: Store, data: Dict) {
  const done = new Map<string, unknown>()
  try {
    for (const [key, value] of Object.entries(selectSettings(data))) {
      const old = db.dbGet(key)
      const merged =
        key === 'settings-general' && object(value) && object(old) ? { ...old, ...value } : value
      if (!db.dbPut(key, merged)?.ok) return invalid()
      done.set(key, old)
    }
  } catch (e) {
    for (const [k, v] of done)
      if (v == null) db.dbRemove(k)
      else db.dbPut(k, v)
    throw e
  }
}
