import { stat } from 'node:fs/promises'
import { isSearchCommandVisible, normalizeSearchSources } from '@shared/searchSources'
import { isHiddenSearchPath } from '@shared/searchHiddenPaths'
import type { Command } from './commandScanner/types'

/**
 * Inspect a cached launcher only on explicit request. Skip network and sleeping external volumes.
 * @param path Indexed path or resolved executable.
 * @returns True only for confirmed missing files, never for an access error.
 */
async function missing(path: string) {
  if (!/^[cd]:[\\/].+\.(exe|com|cmd|bat|lnk)$/i.test(path)) return false
  try {
    await stat(path)
    return false
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code || '')
  }
}
/**
 * Produce a minimal index view on demand. A shared name is a review hint, never a deletion rule.
 * @param commands Latest installed application scan.
 * @param sources Current exclusions.
 * @param probe Optional missing-path check for tests.
 * @returns Display rows without icons, command arguments or history.
 */
export async function inventory(commands: Command[], sources: unknown, probe = missing) {
  const prefs = normalizeSearchSources(sources)
  const rows = commands
    .filter((c) => c?.path && c.name && !c.searchSource)
    .map((c) => {
      const path = c.path,
        target = c.targetPath || path
      const hidden =
        isHiddenSearchPath(path, prefs.hiddenApplicationPaths) ||
        isHiddenSearchPath(target, prefs.hiddenApplicationPaths)
      return {
        name: c.name,
        path,
        target,
        hidden,
        filtered: !isSearchCommandVisible({ ...c, type: 'app' }, prefs),
        broken: false,
        duplicate: false
      }
    })
  const names = new Map<string, number>()
  const key = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
  for (const row of rows) names.set(key(row.name), (names.get(key(row.name)) || 0) + 1)
  let next = 0
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (next < rows.length) {
        const row = rows[next++]
        row.duplicate = (names.get(key(row.name)) || 0) > 1
        row.broken =
          (await probe(row.path)) || (row.path !== row.target && (await probe(row.target)))
      }
    })
  )
  return rows
}
