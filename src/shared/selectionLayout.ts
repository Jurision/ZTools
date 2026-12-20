export type Scope = 'text' | 'file' | 'folder' | 'image'
type Selection = {
  type: 'text' | 'file' | 'image'
  text?: string
  files?: Array<{ path: string; isDirectory: boolean }>
}
type Action = { name: string; path: string; pluginName?: string; featureCode?: string }
export type Layout = { order: string[]; hidden: string[] }

/**
 * Classify the current selection. Mixed groups use the file layout.
 * @param content Live selection (never stored).
 * @returns Applicable layout, or null for an empty selection.
 */
export function selectionScope(content?: Selection | null): Scope | null {
  if (!content) return null
  if (content.type === 'text') return content.text?.trim() ? 'text' : null
  if (content.type === 'image') return 'image'
  // Explicit paths are necessary before offering anything to a file consumer.
  if (!content.files?.length || content.files.some((f) => !f.path?.trim())) return null
  return content.files.every((f) => f.isDirectory) ? 'folder' : 'file'
}

/**
 * Keep action identifiers independent of labels, payloads and plugin versions.
 * @param item Matched command.
 * @returns Local action identity.
 */
export function actionId(item: Action): string {
  // Paths identify installed applications only when no plugin identity exists.
  return JSON.stringify([item.pluginName || item.path, item.featureCode || ''])
}

/**
 * Apply the file-only contract even if the market plugin matches a text alias.
 * @param items Commands matched by the existing enabled-plugin rules.
 * @param scope Selection kind.
 * @returns Matching actions, with one clear label for the share command.
 */
export function matchingActions<T extends Action>(items: T[], scope: Scope | null): T[] {
  const output: T[] = []
  for (const item of items) {
    if (item.pluginName !== 'fileshare') {
      output.push(item)
      continue
    }
    // Keep disabled plugins absent and reject non-file entry points.
    if ((scope === 'file' || scope === 'folder') && item.featureCode === 'share') {
      output.push({ ...item, name: '文件共享' })
    }
  }
  return output
}

/**
 * Read a small, per-kind preference object and tolerate damaged local storage.
 * @param raw Serialized layout.
 * @returns Valid preferences or the default.
 */
export function parseLayout(raw: string | null): Layout {
  try {
    const data = JSON.parse(raw || '{}')
    // Never use arbitrary object properties as keys.
    if (
      [data.order, data.hidden].every(
        (list) => Array.isArray(list) && list.every((id) => typeof id === 'string')
      )
    ) {
      return { order: data.order, hidden: data.hidden }
    }
  } catch {
    /* Ignore invalid preferences. */
  }
  return { order: [], hidden: [] }
}

/**
 * Apply stored order without discarding actions that only match some selections.
 * @param rows Live matches from one section.
 * @param order User ranking.
 * @returns Visible candidates in stable order.
 */
export function ranked<T extends { id: string }>(rows: T[], order: string[]): T[] {
  // Stable sorting preserves relevance for new and unranked matches.
  const ranks = new Map(order.map((id, i) => [id, i]))
  return [...rows].sort(
    (a, b) => (ranks.get(a.id) ?? order.length) - (ranks.get(b.id) ?? order.length)
  )
}

/**
 * Reorder one section without overwriting preferences for absent results.
 * @param ids Current action IDs in display order.
 * @param from Moved action ID.
 * @param to Destination ID.
 * @param previous Full stored order.
 * @returns New stored order.
 */
export function moveAction(ids: string[], from: string, to: string, previous: string[]): string[] {
  const start = ids.indexOf(from),
    end = ids.indexOf(to)
  if (start < 0 || end < 0 || start === end) return previous
  // Substitute only the slots visible in this selection.
  const visible = new Set(ids)
  const merged = [...new Set([...previous, ...ids])]
  const moved = [...ids]
  moved.splice(start, 1)
  moved.splice(end, 0, from)
  let next = 0
  return merged.map((id) => (visible.has(id) ? moved[next++] : id))
}
