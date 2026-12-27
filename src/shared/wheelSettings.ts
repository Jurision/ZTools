export const wheelSettingsKey = 'super-panel-wheel-settings'
export const defaults = {
  holdMs: 300,
  diameter: 304,
  deadZone: 38,
  iconSize: 40,
  light: false,
  opacity: 100,
  accent: '#397de4',
  showName: true
}
export type WheelSettings = typeof defaults

/**
 * Keep the inner cancel area clear of the icon centers and neighboring icons separate.
 * @param diameter Logical window size including the shadow.
 * @returns Safe maxima for this layout.
 */
export function limits(diameter: number) {
  return {
    deadZone: Math.min(80, Math.floor((diameter - 24) * 0.34 - 12)),
    iconSize: Math.min(72, Math.floor((diameter - 24) * 0.21))
  }
}
/**
 * Normalize old, missing and malformed values before starting a gesture.
 * @param raw Settings from the database or editor.
 * @returns A complete bounded snapshot.
 */
export function wheelSettings(raw?: Partial<WheelSettings> | null): WheelSettings {
  /**
   * Round a numeric option, falling back to its original value.
   * @param key Setting name.
   * @param min Minimum allowed.
   * @param max Maximum allowed.
   * @param step Granularity.
   * @returns Valid setting.
   */
  function clamp(
    key: 'holdMs' | 'diameter' | 'deadZone' | 'iconSize' | 'opacity',
    min: number,
    max: number,
    step = 1
  ) {
    const n = raw?.[key]
    return Math.min(
      max,
      Math.max(
        min,
        typeof n === 'number' && Number.isFinite(n) ? Math.round(n / step) * step : defaults[key]
      )
    )
  }
  const diameter = clamp('diameter', 200, 450, 2)
  const cap = limits(diameter)
  return {
    diameter,
    light: raw?.light === true,
    showName: raw?.showName !== false,
    opacity: clamp('opacity', 55, 100),
    accent:
      typeof raw?.accent === 'string' && /^#[0-9a-f]{6}$/i.test(raw.accent)
        ? raw.accent
        : defaults.accent,
    holdMs: clamp('holdMs', 150, 800, 10),
    deadZone: clamp('deadZone', 15, cap.deadZone),
    iconSize: clamp('iconSize', 20, cap.iconSize)
  }
}
