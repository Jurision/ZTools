import type { MousePrefs } from '../../shared/mouseControls'
import { createConnection, type Socket } from 'node:net'
import type { PanelEntry } from './superPanelShortcuts'

export type Slot = PanelEntry | null
export const dwellMs = 350
export interface WheelPointer {
  origin: Point
  press: Point
  outer: number
  radius: number
  entered: boolean
  selected: number
  retained: boolean
  since: number
}

/**
 * Hit-test the painted circle, not the rectangular window shadow. Near a monitor edge a
 * clamped wheel may start away from the press, so let the user enter it from that point.
 * @param state Live gesture geometry in DIP.
 * @param point Current cursor location.
 * @returns Null beyond the rim, -1 at rest, otherwise a clockwise sector.
 */
export function wheelHit(state: WheelPointer, point: Point): number | null {
  const { origin, press, outer, radius, entered } = state
  const distance = Math.hypot(point.x - origin.x, point.y - origin.y)
  if (distance > outer) {
    if (!entered && distance <= Math.hypot(press.x - origin.x, press.y - origin.y) + 8) return -1
    return null
  }
  state.entered = true
  return direction(origin, point, state.selected, radius, press)
}

/**
 * A dwell belongs to one uninterrupted visit to a single sector, after release only.
 * @param state Current gesture including the active sector.
 * @param sector Latest hit, -1 in the center.
 * @param now Monotonic timestamp.
 * @param delay Required dwell in milliseconds, or zero for click-only mode.
 * @returns Whether the occupied sector can fire now.
 */
export function dwellReady(state: WheelPointer, sector: number, now: number, delay = dwellMs) {
  if (sector !== state.selected) {
    state.selected = sector
    state.since = now
  }
  return state.retained && sector >= 0 && delay > 0 && now - state.since >= delay
}
export type Point = { x: number; y: number }

/** Convert only the physical helper packet. Electron pointer samples are already in DIP. */
export function wheelPoint(point: Point, convert: (point: Point) => Point): Point {
  return convert({ x: point.x, y: point.y })
}
export type Edge = Point & { kind: 'begin' | 'end' | 'cancel' | 'next' | 'prev'; owner: number }
/** Validate complete pages, including legacy single-page layouts.
 * @param n Stored positions.
 * @returns True for one to eight pages.
 */
export function validPageSize(n: number) {
  return n >= 8 && n <= 64 && n % 8 === 0
}
/** Pad the trailing positions of a group without moving the original pins.
 * @param entries Active favorites or group members.
 * @returns Eight positions per page.
 */
export function wheelPages(entries: Slot[]): Slot[][] {
  return Array.from({ length: Math.max(1, Math.ceil(entries.length / 8)) }, (_, p) =>
    Array.from({ length: 8 }, (_, i) => entries[p * 8 + i] ?? null)
  )
}
export const wheelKey = 'super-panel-wheel-v1'
export const profileKey = 'super-panel-wheel-profiles-v1'

/**
 * Canonicalize an executable basename shared with the Windows helper.
 * @param value Window application or editor input.
 * @returns Lowercase basename or empty for the default layout.
 */
export function appKey(value?: string): string {
  const name = typeof value === 'string' ? value.split(/[\\/]/).pop()?.trim().toLowerCase() : ''
  return name && name.length <= 250 && !/[<>:"|?*\p{Cc}]/u.test(name) && !/^\.+$/.test(name)
    ? name.endsWith('.exe')
      ? name
      : name + '.exe'
    : ''
}

/**
 * Require complete eight-direction pages for application-specific layouts.
 * @param data Saved local profiles.
 * @returns Validated application map.
 */
export function wheelProfiles(data: unknown): Record<string, Slot[]> {
  return Object.fromEntries(
    Object.entries(data && typeof data === 'object' ? data : {}).filter(
      ([key, slots]) =>
        key && key === appKey(key) && Array.isArray(slots) && validPageSize(slots.length)
    )
  )
}

/**
 * Frame exclusions separately from the original delay byte. Repeat delay last for older helpers.
 * @param ms Hold delay.
 * @param names Excluded apps, never full paths.
 * @param prefs Optional validated physical button behavior.
 * @returns Bounded wire data.
 */
export function mouseSettings(ms: number, names: string[] = [], prefs?: MousePrefs) {
  const flags = prefs
    ? ['?' + [prefs.copyMs, +prefs.tapVoice, +prefs.holdWheel, +prefs.swap, prefs.voice].join(',')]
    : []
  const list = [...flags, ...new Set(names.map(appKey).filter(Boolean))].join('|')
  const delay = Buffer.from([Math.round(ms / 10)])
  return Buffer.byteLength(list) > 65535
    ? delay
    : Buffer.concat([Buffer.from([0]), Buffer.from(list), Buffer.from([10]), delay])
}

/**
 * Pick one of eight clockwise sectors starting at twelve o'clock.
 * @param origin Actual center of the visible disc in DIP.
 * @param previous Highlighted sector, or -1.
 * @param radius Cancel distance in DIP.
 * @param press Initial press, which can be offset near a screen edge.
 * @param point Latest cursor or release position.
 * @returns Slot number or -1 inside the cancel circle.
 */
export function direction(
  origin: Point,
  point: Point,
  previous = -1,
  radius = 38,
  press = origin
): number {
  const x = point.x - origin.x,
    y = point.y - origin.y
  // Moving the window inward must not turn a stationary release into a selection.
  if (Math.hypot(x, y) < radius || Math.hypot(point.x - press.x, point.y - press.y) < 8) return -1
  const angle = ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360
  const delta = Math.abs(((angle - previous * 45 + 540) % 360) - 180)
  if (previous >= 0 && delta <= 28.5) return previous
  return Math.floor(angle / 45 + 0.5) % 8
}

/**
 * Keep the disc visible on small and negative-coordinate work areas.
 * @param p Original press point.
 * @param area Monitor work area.
 * @param diameter User preference in DIP.
 * @returns Window bounds in logical pixels.
 */
export function wheelBounds(
  p: Point,
  area: Point & { width: number; height: number },
  diameter = 304
) {
  const size = Math.min(diameter, area.width, area.height)
  return {
    x: Math.round(Math.max(area.x, Math.min(p.x - size / 2, area.x + area.width - size))),
    y: Math.round(Math.max(area.y, Math.min(p.y - size / 2, area.y + area.height - size))),
    width: size,
    height: size
  }
}

/**
 * Seed from individual visible entries once. Null slots are intentional.
 * @param pins Current panel shortcuts.
 * @param stored Independent wheel snapshot.
 * @param disabled Disabled plugin paths.
 * @returns Complete pages and the available import targets.
 */
export function wheelLayout(
  pins: PanelEntry[],
  stored: unknown,
  disabled: Set<string>,
  editing = false
) {
  const choices = (Array.isArray(pins) ? pins : [])
    .flatMap((p) => (p?.isFolder ? (p.items ?? []) : [p]))
    .filter((p) => p?.path && !p.isFolder && !(p.type === 'plugin' && disabled.has(p.path)))
  const saved = Array.isArray(stored) ? stored : choices
  const folders = (Array.isArray(pins) ? pins : [])
    .filter((p) => p?.isFolder && p.id && Array.isArray(p.items))
    .map((p) => ({
      name: p.name,
      id: p.id,
      isFolder: true,
      path: 'wheel-group:' + p.id,
      items: p.items!.filter(
        (item) =>
          item?.path && !item.isFolder && !(item.type === 'plugin' && disabled.has(item.path))
      )
    }))
  const slots: Slot[] = Array.from(
    { length: Array.isArray(stored) && validPageSize(saved.length) ? saved.length : 8 },
    (_, i) => {
      const item = saved[i]
      if (item?.isFolder && item.path === 'wheel-local:' && Array.isArray(item.items)) {
        return {
          ...item,
          items: item.items.map((child: PanelEntry) =>
            !editing && child?.type === 'plugin' && disabled.has(child.path || '') ? null : child
          )
        }
      }
      if (item?.isFolder) return folders.find((f) => f.id === item.id) ?? null
      return item?.path ? item : null
    }
  )
  return { slots, choices: [...folders, ...choices] }
}

/**
 * Validate the helper protocol; do not accept a launch target from the wire.
 * @param line One bounded ASCII gesture event.
 * @param now Current epoch time.
 * @returns Physical coordinates and owner, or null for stale or malformed input.
 */
export function parseEdge(line: string, now: number): Edge | null {
  const m = /^(begin|end|cancel|next|prev) (-?\d{1,6}) (-?\d{1,6}) (\d{1,10}) (\d{13})$/.exec(line)
  if (!m || !Number(m[4]) || Math.abs(now - Number(m[5])) > 1000) return null
  return { kind: m[1] as Edge['kind'], x: Number(m[2]), y: Number(m[3]), owner: Number(m[4]) }
}

/**
 * Connect only to the helper on this machine. Disconnection invalidates a pending hold.
 * @param ready Prepare the renderer and receive a function that updates the helper delay.
 * @param receive Consume validated gesture edges.
 * @param cancel Abort an incomplete session.
 * @returns Cleanup callback.
 */
export function listenWheel(
  ready: (
    update: (ms: number, names?: string[], prefs?: MousePrefs) => void,
    retain: (active: boolean) => void,
    visible: (active: boolean) => void
  ) => void,
  receive: (edge: Edge) => void,
  cancel: () => void
) {
  let stopped = false,
    socket: Socket | undefined,
    retry: NodeJS.Timeout | undefined
  /**
   * Retry after a helper restart, without opening any listening port.
   * @returns Nothing.
   */
  function connect() {
    if (stopped) return
    const stream = createConnection('\\\\.\\pipe\\ZTools.Wheel.' + process.env.USERNAME)
    socket = stream
    let buffer = ''
    stream.setEncoding('utf8')
    stream.on('connect', () =>
      ready(
        (ms, names, prefs) => {
          if (!stream.destroyed && stream.writable) stream.write(mouseSettings(ms, names, prefs))
        },
        (active) => {
          // Reserved control bytes outside the delay range and the UTF-8 settings frame.
          if (!stream.destroyed && stream.writable) stream.write(Buffer.from([active ? 254 : 255]))
        },
        (active) => {
          if (!stream.destroyed && stream.writable) stream.write(Buffer.from([active ? 252 : 253]))
        }
      )
    )
    stream.on('error', () => stream.destroy())
    stream.on('data', (chunk) => {
      buffer += chunk
      if (buffer.length > 4096) {
        stream.destroy()
        return
      }
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (line === 'ping') continue
        const event = parseEdge(line, Date.now())
        try {
          if (event) receive(event)
          else cancel()
        } catch {
          cancel()
        }
      }
    })
    stream.on('close', () => {
      cancel()
      if (!stopped) retry = setTimeout(connect, 2000)
    })
  }
  connect()
  return () => {
    stopped = true
    clearTimeout(retry)
    socket?.destroy()
  }
}
