export const homeModes = ['最近使用', '最新安装', '最常使用'] as const
export type HomeMode = (typeof homeModes)[number]

export interface HomeRows {
  recentRows: number
  installedRows: number
  frequentRows: number
}

/**
 * Normalize persisted row counts and the single-number event used by older settings plugins.
 * @param settings General preferences or legacy recent-row value.
 * @returns Independent row counts within the supported range.
 */
export function normalizeHomeRows(settings: Partial<HomeRows> | number): HomeRows {
  const data = typeof settings === 'number' ? { recentRows: settings } : settings
  const valid = (rows?: number): number =>
    rows && Number.isInteger(rows) && rows >= 1 && rows <= 4 ? rows : 2
  return {
    recentRows: valid(data.recentRows),
    installedRows: valid(data.installedRows),
    frequentRows: valid(data.frequentRows)
  }
}

export interface HomePreferences extends HomeRows {
  installDays: 7 | 30 | 90 | 0
  showAppUpdates: boolean
}

/**
 * Read installation filters independently of the three existing layout preferences.
 * @param settings Saved preferences or an older settings event.
 * @returns Only an explicit opt-in exposes updates. Zero means no age limit.
 */
export function normalizeHomePreferences(
  settings: Partial<HomePreferences> | number
): HomePreferences {
  const data = typeof settings === 'number' ? {} : settings
  const days = data.installDays
  return {
    ...normalizeHomeRows(settings),
    installDays: days === 7 || days === 90 || days === 0 ? days : 30,
    showAppUpdates: data.showAppUpdates === true
  }
}
