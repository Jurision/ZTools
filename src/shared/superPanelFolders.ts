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
        // A released shortcut inherits the folder's page, including page zero.
        next.push(
          'panelPage' in folder ||
            (children[0] && typeof children[0] === 'object' && 'panelPage' in children[0])
            ? assignPanelPage({ ...children[0] }, panelPage(folder))
            : children[0]
        )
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

/**
 * Restore removals newest first, without overwriting intervening layout changes.
 * @param items Live layout including hidden entries.
 * @param removed Folder snapshots in removal order.
 * @returns Reconstructed layout with no duplicate folder IDs.
 */
export function undoPanelGroups<T>(
  items: T[],
  removed: { index: number; folder: T & { id: string } }[]
): T[] {
  const restored = [...items]
  for (const { index, folder } of [...removed].reverse()) {
    if (!restored.some((item) => (item as { id?: string }).id === folder.id))
      restored.splice(index, 0, folder)
  }
  return restored
}

/**
 * Legacy, malformed and out-of-range page numbers stay on the first page.
 * @param item Stored command or folder.
 * @returns Zero-based page index.
 */
export function panelPage(item: unknown): number {
  const page = (item as { panelPage?: number })?.panelPage
  return typeof page === 'number' && Number.isInteger(page) && page >= 0 && page < 8 ? page : 0
}

/**
 * Assign an existing tile to a page without changing its identity or legacy first-page format.
 * @param item Mutable tile or newly copied member.
 * @param page Zero-based destination.
 * @returns The same tile for insertion into a new position.
 */
export function assignPanelPage<T>(item: T, page: number): T {
  const entry = item as T & { panelPage?: number }
  if (page === 0) delete entry.panelPage
  else entry.panelPage = page
  return item
}
