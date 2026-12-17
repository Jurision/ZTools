import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { PanelEntry } from './superPanelShortcuts'
import type { ApplicationIdentity } from '../../shared/applicationIdentity'

type App = ApplicationIdentity & { icon?: string }
const prefix = 'ztools-icon://'
const backups = new Map<string, string>()
const saved = new Map<string, string>()

/**
 * Normalize Windows launcher paths while retaining case-sensitive arguments elsewhere.
 * @param value Launcher path or store activation ID.
 * @returns Stable lookup key.
 */
function key(value: string): string {
  return /^(?:uwp:|[a-z]:[\\/])/i.test(value) ? value.replaceAll('/', '\\').toLowerCase() : value
}

/**
 * Refresh automatic icons without rewriting launch routes, custom images or layout.
 * @param layout Complete panel including disabled entries.
 * @param apps Current application snapshot.
 * @param root Isolated application data directory.
 * @returns Display tree with updated icon sources.
 */
export function resolvePanelIcons(layout: PanelEntry[], apps: App[], root: string): PanelEntry[] {
  const direct = new Map<string, App | null>()
  const aliases = new Map<string, App | null>()
  // Never guess by display name or a shared browser executable.
  for (const app of apps) {
    if (typeof app?.path !== 'string' || typeof app.icon !== 'string' || !app.icon) continue
    const id = key(app.path)
    direct.set(id, direct.has(id) ? null : app)
    for (const route of [
      ...(Array.isArray(app.sourcePaths) ? app.sourcePaths : []),
      ...(Array.isArray(app.previousLaunchPaths) ? app.previousLaunchPaths : []),
      ...(Array.isArray(app.launchVariants) ? app.launchVariants.map((v) => v?.path) : [])
    ]) {
      if (typeof route !== 'string' || !route) continue
      const alias = key(route)
      aliases.set(alias, aliases.has(alias) && aliases.get(alias) !== app ? null : app)
    }
  }

  backups.clear()
  /**
   * Bind each automatic file-backed icon to a private, stable fallback.
   * @param item Pinned shortcut or group.
   * @returns Original entry or a display-only copy.
   */
  function resolve(item: PanelEntry): PanelEntry {
    if (item?.isFolder && Array.isArray(item.items))
      return { ...item, items: item.items.map(resolve) }
    if (
      typeof item?.path !== 'string' ||
      !item.path ||
      item.panelIcon ||
      !['direct', 'app'].includes(item.type ?? '')
    )
      return item
    const id = key(item.path)
    const match = direct.has(id) ? direct.get(id) : aliases.get(id)
    const icon = match?.icon || item.icon
    if (typeof icon !== 'string') return item
    if (!icon.startsWith(prefix)) return icon ? { ...item, icon } : item
    try {
      const file = decodeURIComponent(icon.slice(prefix.length))
      const digest = createHash('sha256').update(id).digest('hex')
      backups.set(file, path.join(root, 'panel-icon-cache', digest + '.png'))
    } catch {
      // A malformed legacy URL must not prevent other shortcuts from loading.
      return item
    }
    return { ...item, icon }
  }
  const result = layout.map(resolve)
  const active = new Set(backups.values())
  for (const file of saved.keys()) if (!active.has(file)) saved.delete(file)
  return result
}

/**
 * Look up a registered panel source, never a cache destination supplied by a renderer.
 * @param source Decoded source path.
 * @returns Private backup path for this pinned app, if any.
 */
export function panelBackup(source: string): string | undefined {
  return backups.get(source)
}

/**
 * Keep one last good image per app. Cache failures cannot break display.
 * @param file Private cache destination.
 * @param png Verified PNG bytes.
 * @returns Resolves after best-effort atomic replacement.
 */
export async function savePanelIcon(file: string, png: Buffer): Promise<void> {
  if (png.length > 1024 * 1024) return
  const digest = createHash('sha256').update(png).digest('hex')
  if (saved.get(file) === digest) return
  const tmp = file + '.' + randomUUID()
  try {
    if (!(await readFile(file).catch(() => null))?.equals(png)) {
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(tmp, png)
      await rename(tmp, file)
    }
    saved.set(file, digest)
  } catch {
    await unlink(tmp).catch(() => {})
  }
}
