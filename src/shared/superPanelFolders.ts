/**
 * Release single members in place using the complete stored membership.
 * Disabled plugins count and existing empty folders remain usable drop targets.
 * @param items Ordered shortcuts and folders before display filtering.
 * @param remove Predicate for explicit unpinning or legacy-command cleanup.
 * @returns Original array when unchanged, otherwise the normalized tree.
 */
export function normalizePanelFolders<T>(items: T[], remove?: (item: T) => boolean): T[] {
  let changed = false
  const next: T[] = []
  for (const item of items) {
    if (remove?.(item)) {
      changed = true
      continue
    }
    const folder = item as T & { isFolder?: boolean; items?: T[] }
    if (folder?.isFolder && Array.isArray(folder.items)) {
      const children = normalizePanelFolders(folder.items, remove)
      if (children.length === 1) {
        next.push(children[0])
        changed = true
        continue
      }
      if (children !== folder.items) {
        next.push({ ...item, items: children })
        changed = true
        continue
      }
    }
    next.push(item)
  }
  return changed ? next : items
}
