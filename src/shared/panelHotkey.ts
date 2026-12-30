export type HotkeyMode = 'auto' | 'global' | 'window'

/**
 * Accept older pins as automatic while rejecting malformed new modes.
 * @param value Optional stored or submitted choice.
 * @returns Valid mode or null on invalid data.
 */
export function parseHotkeyMode(value: unknown): HotkeyMode | null {
  if (value === undefined) return 'auto'
  return value === 'global' || value === 'window' || value === 'auto' ? value : null
}

export const windowOnlyKeys = new Set([
  'Tab',
  'Enter',
  'Escape',
  'Space',
  'Left',
  'Right',
  'Up',
  'Down'
])
export const panelModifiers = ['Win', 'Ctrl', 'Alt', 'Shift']
export const panelKeys = [
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  ...Array.from({ length: 12 }, (_, i) => 'F' + (i + 1)),
  'Space',
  'Tab',
  'Enter',
  'Escape',
  'Backspace',
  'Delete',
  'Left',
  'Right',
  'Up',
  'Down',
  'Minus',
  'Equal',
  'Comma',
  'Period',
  'Slash'
]
export const keyboardIcon =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48"><rect width="48" height="48" rx="11" fill="#3569cc"/><g fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round"><rect x="5" y="12" width="38" height="24" rx="4"/><path d="M11 19h26M11 24h26" stroke-dasharray="1 5.25"/><path d="M16 30h16"/></g></svg>'
  )

/**
 * Accept one known key with distinct modifiers, never a command or a sequence.
 * @param value Panel key combination.
 * @returns Canonical identity and native key names, or null for invalid input.
 */
export function parsePanelHotkey(
  value: unknown
): { path: string; key: string; modifiers: string[]; name: string } | null {
  if (typeof value !== 'string' || value.length > 48) return null
  const parts = value.split('+')
  const key = parts.pop()
  if (!key || !panelKeys.includes(key)) return null
  const mods = panelModifiers.filter((m) => parts.includes(m))
  if (
    mods.length !== parts.length ||
    (!mods.length && !windowOnlyKeys.has(key) && !/^F\d+$/.test(key))
  )
    return null
  const path = [...mods, key].join('+')
  return {
    path,
    key: key.toLowerCase(),
    modifiers: mods.map((m) => m.toLowerCase()),
    name: path === 'Win+Ctrl+O' ? '屏幕键盘' : path
  }
}
