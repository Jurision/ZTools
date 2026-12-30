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

export const maxPanelSteps = 8
export const maxPanelDelay = 5000
export interface PanelKeyStep {
  chord: string
  delay: number
}

/**
 * Keep existing chord identities intact. Only the gaps between keys are stored.
 * @param steps Ordered chords with their post-key waits in milliseconds.
 * @returns Stable shortcut identity including the timing.
 */
export function panelKeyPath(steps: PanelKeyStep[]): string {
  if (steps.length === 1) return steps[0].chord
  return (
    'seq:' +
    steps.map((step, i) => step.chord + (i === steps.length - 1 ? '' : '@' + step.delay)).join(';')
  )
}

/**
 * Validate stored sequences and editor drafts with the same chord allowlist.
 * @param value Saved identity or untrusted editor input.
 * @returns Canonical identity and steps, or null if any step is malformed.
 */
export function parsePanelKeys(
  value: unknown
): { steps: PanelKeyStep[]; path: string; name: string } | null {
  if (typeof value !== 'string' || value.length > 512) return null
  const sequence = value.startsWith('seq:')
  const raw = sequence ? value.slice(4).split(';') : [value]
  if (sequence && (raw.length < 2 || raw.length > maxPanelSteps)) return null
  const steps: PanelKeyStep[] = []
  for (const [i, part] of raw.entries()) {
    const pieces = part.split('@')
    const last = i === raw.length - 1
    if (pieces.length !== (last ? 1 : 2)) return null
    const key = parsePanelHotkey(pieces[0])
    const delay = last ? 0 : Number(pieces[1])
    if (!key || (!last && !/^(0|[1-9][0-9]{0,3})$/.test(pieces[1])) || delay > maxPanelDelay)
      return null
    steps.push({ chord: key.path, delay })
  }
  const path = panelKeyPath(steps)
  return {
    steps,
    path,
    name: sequence ? steps.map((step) => step.chord).join(' → ') : parsePanelHotkey(path)!.name
  }
}
