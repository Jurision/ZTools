import { parsePanelHotkey } from './panelHotkey'
export const mouseKey = 'mouse-controls-v1'
export const mouseDefaults = {
  copyMs: 300,
  dwellMs: 350,
  retain: true,
  tapVoice: true,
  holdWheel: true,
  swap: false,
  voice: 'Ctrl+Win+A'
}
export type MousePrefs = typeof mouseDefaults
/** Limit the voice toggle to one modifier chord with a letter.
 * @param raw Shortcut text.
 * @returns Canonical hotkey or undefined.
 */
export function voiceKey(raw: unknown) {
  const parsed = parsePanelHotkey(raw)
  if (!parsed || !/^[a-z]$/.test(parsed.key) || parsed.modifiers.length < 2) return
  return parsed.path
}
/** Check local input preferences on read and import.
 * @param raw Settings object.
 * @returns Preferences that both host and helper accept.
 */
export function mousePrefs(raw?: Partial<MousePrefs> | null): MousePrefs {
  /** Normalize delay values to ten-millisecond steps.
   * @param n Stored delay.
   * @param max Maximum allowed threshold.
   * @param fallback Delay for invalid input.
   * @returns Safe delay in milliseconds.
   */
  const clamp = (n: unknown, max: number, fallback: number) =>
    typeof n === 'number' && Number.isFinite(n)
      ? Math.min(max, Math.max(150, Math.round(n / 10) * 10))
      : fallback
  return {
    copyMs: clamp(raw?.copyMs, 1000, 300),
    dwellMs: raw?.dwellMs === 0 ? 0 : clamp(raw?.dwellMs, 1500, 350),
    retain: raw?.retain !== false,
    tapVoice: raw?.tapVoice !== false,
    holdWheel: raw?.holdWheel !== false,
    swap: raw?.swap === true,
    voice: voiceKey(raw?.voice) || voiceKey(mouseDefaults.voice)!
  }
}
/** Compare local bindings only. Repeated outbound shortcuts are intentional.
 * @param data Stored rules and draft overrides, no provider data.
 * @returns Human-readable collisions.
 */
export function shortcutWarnings(data: Record<string, any>) {
  const keys = new Map<string, { label: string; action: boolean }[]>()
  /** Compare keyboard chords independently of modifier order.
   * @param raw Stored shortcut.
   * @param label Local feature label.
   * @param action True when the command only sends keys.
   * @returns Nothing.
   */
  const add = (raw: unknown, label: string, action = false) => {
    if (typeof raw !== 'string' || !raw.trim()) return
    const key = raw
      .toLowerCase()
      .replace(/commandorcontrol|cmdorctrl|control|mod\b/g, 'ctrl')
      .replace(/super|meta|command|windows/g, 'win')
      .replace(/\s+/g, '')
      .split('+')
      .sort()
      .join('+')
    const entries = keys.get(key) ?? []
    if (!entries.some((e) => e.label === label)) entries.push({ label, action })
    keys.set(key, entries)
  }
  const general = data['settings-general'] || {}
  add(general.hotkey || 'Ctrl+Space', '主搜索框')
  add(general.quickSearch?.triggers?.translate?.shortcut ?? 'Ctrl+Shift+T', '翻译')
  add(general.quickSearch?.triggers?.files?.shortcut, '文件搜索')
  add('Ctrl+Shift+F10', '鼠标复制粘贴')
  add('Ctrl+Shift+F11', '语音搜索入口')
  add(mousePrefs(data[mouseKey]).voice, '输入法语音')
  for (const k of ['app-shortcuts', 'global-shortcuts']) {
    if (Array.isArray(data[k]))
      data[k].forEach((a: any, n: number) =>
        add(
          a?.shortcut,
          (k === 'global-shortcuts' ? '全局' : '应用内') +
            '指令 ' +
            (a?.name || a?.command?.name || n + 1) +
            ' #' +
            (n + 1)
        )
      )
  }
  /** Walk nested favorites without treating unrelated launch paths as hotkeys.
   * @param slots Panel items or wheel pages.
   * @param label Layout name.
   * @returns Nothing.
   */
  const visit = (slots: unknown, label: string) => {
    if (Array.isArray(slots))
      for (const e of slots) {
        if (e?.type === 'panel-hotkey')
          add(e.path, label + ' · ' + (e.panelName || e.name || e.path), true)
        if (e?.isFolder && Array.isArray(e.items)) visit(e.items, label)
      }
  }
  visit(data['super-panel-pinned'], '超级面板')
  visit(data['super-panel-wheel-v1'], '默认轮盘')
  for (const [app, slots] of Object.entries(data['super-panel-wheel-profiles-v1'] || {}))
    visit(slots, app + ' 轮盘')
  return [...keys]
    .filter(([, a]) => a.length > 1 && a.some((e) => !e.action))
    .map(([key, a]) => key.toUpperCase() + ' 可能冲突 · ' + a.map((e) => e.label).join(' / '))
}
