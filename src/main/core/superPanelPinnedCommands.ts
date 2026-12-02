import { normalizePanelFolders } from '../../shared/superPanelFolders.js'
interface SuperPanelPinnedCommandMatch {
  path?: string
  featureCode?: string
}

function matchesPinnedCommand(item: any, match: SuperPanelPinnedCommandMatch): boolean {
  if (match.featureCode !== undefined && item?.featureCode !== match.featureCode) {
    return false
  }
  if (match.path !== undefined && item?.path !== match.path) {
    return false
  }
  return match.featureCode !== undefined || match.path !== undefined
}

/**
 * Unpin matching commands and release the last member of a group.
 * @param items Stored pinned items.
 * @param match Fields identifying the command to unpin.
 * @returns Updated items and whether a match was removed.
 */
export function filterSuperPanelPinnedCommands(
  items: any[],
  match: SuperPanelPinnedCommandMatch
): { items: any[]; changed: boolean } {
  const next = normalizePanelFolders(items, (item) => matchesPinnedCommand(item, match))
  return { items: next, changed: next !== items }
}
