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
 * Unpin matching commands without flattening or removing folders.
 * @param items Stored pinned items.
 * @param match Fields identifying the command to unpin.
 * @returns Updated items and whether a match was removed.
 */
export function filterSuperPanelPinnedCommands(
  items: any[],
  match: SuperPanelPinnedCommandMatch
): { items: any[]; changed: boolean } {
  let changed = false
  const nextItems: any[] = []

  for (const item of items) {
    if (matchesPinnedCommand(item, match)) {
      changed = true
      continue
    }

    // 递归处理文件夹内部的指令；保留命名分组及其余成员。
    if (item?.isFolder && Array.isArray(item.items)) {
      const filtered = filterSuperPanelPinnedCommands(item.items, match)
      if (filtered.changed) changed = true

      nextItems.push(filtered.changed ? { ...item, items: filtered.items } : item)
      continue
    }

    nextItems.push(item)
  }

  return { items: nextItems, changed }
}
