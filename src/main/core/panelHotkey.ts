import {
  parsePanelKeys,
  parsePanelHotkey,
  parseHotkeyMode,
  windowOnlyKeys
} from '../../shared/panelHotkey'
import type { PanelEntry } from './superPanelShortcuts'

interface Focus {
  hwnd?: number
  pid?: number
}
interface Dispatch {
  hide: () => void
  active: () => Focus | null
  tap: (key: string, ...modifiers: string[]) => boolean
  panelHandle?: number
  restoreLocal?: (handle: number) => void
  cancelled?: () => boolean
}

/**
 * Resolve the dispatch policy from the saved pin, never the incoming IPC payload.
 * @param path Requested chord.
 * @param layout Current pins, including grouped shortcuts.
 * @param previous Window that owned input before the panel opened.
 * @param io Native focus and input operations.
 * @returns True only when every requested step succeeded.
 */
export async function sendPanelHotkey(
  path: unknown,
  layout: PanelEntry[],
  previous: Focus | null,
  io: Dispatch
): Promise<boolean> {
  const plan = parsePanelKeys(path)
  if (!plan || path !== plan.path || !Array.isArray(layout)) return false
  const sequence = plan.steps.length > 1
  const parsed = parsePanelHotkey(plan.steps[0].chord)!
  const pin = layout
    .flatMap((item) => (item?.isFolder ? (item.items ?? []) : [item]))
    .find((item) => item?.type === 'panel-hotkey' && item.path === path)
  if (!pin || io.cancelled?.()) return false
  const mode = parseHotkeyMode(pin.hotkeyMode)
  if (!mode) return false
  const handle = previous?.hwnd
  const target = handle && handle !== io.panelHandle ? handle : undefined
  // Explicit global bindings do not need a destination. With no target, auto
  // may dispatch a Windows chord but must never type into an unrelated application.
  if (
    !sequence &&
    ((mode === 'global' && !windowOnlyKeys.has(path)) ||
      (mode === 'auto' && !target && parsed.modifiers.includes('win')))
  ) {
    const sent = io.tap(parsed.key, ...parsed.modifiers)
    if (sent) io.hide()
    return sent
  }
  if (!target) return false
  io.hide()
  // Electron sometimes leaves the hidden panel active. Restore only the exact
  // local window, never a different window selected solely by process ID.
  if (previous?.pid === process.pid) io.restoreLocal?.(target)
  for (let attempt = 0; attempt < 28; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 25))
    if (io.cancelled?.()) return false
    const active = io.active()
    if (!active?.hwnd) continue
    if (active.hwnd === io.panelHandle) {
      // Windows can still report the panel after hide(). Retry exact local
      // focus once, then let Windows handle Win chords only while still here.
      if (attempt === 2 && previous?.pid === process.pid) io.restoreLocal?.(target)
      if (!sequence && attempt >= 6 && mode === 'auto' && parsed.modifiers.includes('win'))
        return io.tap(parsed.key, ...parsed.modifiers)
      continue
    }
    if (active.hwnd !== target || (previous?.pid && active.pid && previous.pid !== active.pid))
      return false
    if (!sequence) return io.tap(parsed.key, ...parsed.modifiers)
    // Check throughout each gap, including the final instant before dispatch.
    // A lost target must cancel the tail even if the user switches back.
    const pid = previous?.pid ?? active.pid
    const stillActive = (): boolean => {
      const owner = io.active()
      return !io.cancelled?.() && owner?.hwnd === target && (!pid || owner.pid === pid)
    }
    for (const step of plan.steps) {
      const key = parsePanelHotkey(step.chord)!
      if (!stillActive() || !io.tap(key.key, ...key.modifiers)) return false
      // Use a monotonic deadline so Windows timer rounding does not accumulate.
      const until = performance.now() + step.delay
      while (performance.now() < until) {
        const remaining = Math.ceil(until - performance.now())
        await new Promise((resolve) => setTimeout(resolve, Math.min(25, remaining)))
        if (!stillActive()) return false
      }
    }
    return true
  }
  return false
}
