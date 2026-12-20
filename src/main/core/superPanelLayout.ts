export const DEFAULT_SUPER_PANEL_SIZE = { width: 250, height: 400 }
export const MIN_SUPER_PANEL_SIZE = { width: 250, height: 240 }

interface Size {
  width: number
  height: number
}

interface Rectangle extends Size {
  x: number
  y: number
}

/**
 * Validate the dimension portion of a saved placement or legacy size.
 * @param value Untrusted persisted panel size.
 * @returns Rounded positive dimensions with the minimum usable size applied.
 */
export function normalizeSuperPanelSize(value: unknown): Size {
  const size = value as Partial<Size> | null
  return {
    width:
      typeof size?.width === 'number' && Number.isFinite(size.width) && size.width > 0
        ? Math.max(MIN_SUPER_PANEL_SIZE.width, Math.round(size.width))
        : DEFAULT_SUPER_PANEL_SIZE.width,
    height:
      typeof size?.height === 'number' && Number.isFinite(size.height) && size.height > 0
        ? Math.max(MIN_SUPER_PANEL_SIZE.height, Math.round(size.height))
        : DEFAULT_SUPER_PANEL_SIZE.height
  }
}

/**
 * Fit a panel to the cursor's display using Electron DIP coordinates throughout.
 * @param point Current summon location, including negative monitor coordinates.
 * @param size Preferred size; fitting a smaller display must not overwrite it.
 * @param workArea Display bounds excluding taskbars and other reserved space.
 * @returns A visible panel rectangle contained within that display's work area.
 */
export function resolveSuperPanelBounds(
  point: { x: number; y: number },
  size: unknown,
  workArea: Rectangle
): Rectangle {
  const preferred = normalizeSuperPanelSize(size)
  const width = Math.min(preferred.width, Math.max(1, Math.floor(workArea.width)))
  const height = Math.min(preferred.height, Math.max(1, Math.floor(workArea.height)))
  return {
    x: Math.max(workArea.x, Math.min(Math.round(point.x), workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(Math.round(point.y), workArea.y + workArea.height - height)),
    width,
    height
  }
}

interface PanelDisplay {
  id: number
  workArea: Rectangle
}

interface PanelPlacement extends Rectangle {
  displayId: number
  workX: number
  workY: number
}

/**
 * Keep the user's preferred size and the monitor origin together, in logical pixels.
 * @param bounds Last user-selected rectangle, before any temporary fitting.
 * @param display Monitor containing the largest part of the panel.
 * @returns A snapshot compatible with older readers that use only width and height.
 */
export function panelPlacement(bounds: Rectangle, display: PanelDisplay): PanelPlacement {
  return {
    ...normalizeSuperPanelSize(bounds),
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    displayId: display.id,
    workX: display.workArea.x,
    workY: display.workArea.y
  }
}

/**
 * Restore the last monitor-relative position without overwriting a disconnected display's placement.
 * @param point Current summon location, used only before the first placement or on monitor loss.
 * @param saved Legacy size or saved placement in DIP.
 * @param current Display containing the summon point.
 * @param displays Connected displays with current usable work areas.
 * @returns Safe visible bounds plus a one-time migration for a missing or invalid position.
 */
export function restorePanelPlacement(
  point: { x: number; y: number },
  saved: unknown,
  current: PanelDisplay,
  displays: PanelDisplay[]
): { bounds: Rectangle; initial?: PanelPlacement } {
  const p = saved as PanelPlacement | null
  if (!p || ![p.x, p.y, p.workX, p.workY, p.displayId].every(Number.isSafeInteger)) {
    // Old profiles store size alone. Anchor once without persisting a small monitor's width cap.
    const bounds = resolveSuperPanelBounds(point, saved, current.workArea)
    return {
      bounds,
      initial: panelPlacement({ ...bounds, ...normalizeSuperPanelSize(saved) }, current)
    }
  }
  const previous = displays.find((display) => display.id === p.displayId)
  if (!previous) return { bounds: resolveSuperPanelBounds(point, saved, current.workArea) }

  // Respect changes to the desktop origin, DPI and the space occupied by the taskbar.
  const area = previous.workArea
  const anchor = { x: area.x + (p.x - p.workX), y: area.y + (p.y - p.workY) }
  return { bounds: resolveSuperPanelBounds(anchor, saved, area) }
}
