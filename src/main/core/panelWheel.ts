import { createConnection, type Socket } from 'node:net'
import type { PanelEntry } from './superPanelShortcuts'

export type Slot = PanelEntry | null
export type Point = { x: number; y: number }
export type Edge = Point & { kind: 'begin' | 'end' | 'cancel'; owner: number }
export const wheelKey = 'super-panel-wheel-v1'

/**
 * Pick one of eight clockwise sectors starting at twelve o'clock.
 * @param origin Press point in DIP.
 * @param point Latest cursor or release position.
 * @returns Slot number or -1 inside the cancel circle.
 */
export function direction(origin: Point, point: Point): number {
  const x = point.x - origin.x,
    y = point.y - origin.y
  if (Math.hypot(x, y) < 38) return -1
  return (Math.floor((Math.atan2(x, -y) * 4) / Math.PI + 0.5) + 8) % 8
}

/**
 * Keep the disc visible on small and negative-coordinate work areas.
 * @param p Original press point.
 * @param area Monitor work area.
 * @returns Window bounds in logical pixels.
 */
export function wheelBounds(p: Point, area: Point & { width: number; height: number }) {
  const size = Math.min(304, area.width, area.height)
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
 * @returns Eight positions and the available import targets.
 */
export function wheelLayout(pins: PanelEntry[], stored: unknown, disabled: Set<string>) {
  const choices = (Array.isArray(pins) ? pins : [])
    .flatMap((p) => (p?.isFolder ? (p.items ?? []) : [p]))
    .filter((p) => p?.path && !p.isFolder && !(p.type === 'plugin' && disabled.has(p.path)))
  const saved = Array.isArray(stored) ? stored : choices
  const slots: Slot[] = Array.from({ length: 8 }, (_, i) =>
    saved[i]?.path && !saved[i].isFolder ? saved[i] : null
  )
  return { slots, choices }
}

/**
 * Validate the helper protocol; do not accept a launch target from the wire.
 * @param line One bounded ASCII gesture event.
 * @param now Current epoch time.
 * @returns Physical coordinates and owner, or null for stale or malformed input.
 */
export function parseEdge(line: string, now: number): Edge | null {
  const m = /^(begin|end|cancel) (-?\d{1,6}) (-?\d{1,6}) (\d{1,10}) (\d{13})$/.exec(line)
  if (!m || !Number(m[4]) || Math.abs(now - Number(m[5])) > 1000) return null
  return { kind: m[1] as Edge['kind'], x: Number(m[2]), y: Number(m[3]), owner: Number(m[4]) }
}

/**
 * Connect only to the helper on this machine. Disconnection invalidates a pending hold.
 * @param ready Prepare a hidden renderer once connected.
 * @param receive Consume validated gesture edges.
 * @param cancel Abort an incomplete session.
 * @returns Cleanup callback.
 */
export function listenWheel(ready: () => void, receive: (edge: Edge) => void, cancel: () => void) {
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
    stream.on('connect', ready)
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
