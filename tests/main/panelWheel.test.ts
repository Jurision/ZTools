import { it, expect } from 'vitest'
import {
  appKey,
  wheelProfiles,
  mouseSettings,
  direction,
  wheelHit,
  wheelPoint,
  dwellReady,
  wheelBounds,
  wheelLayout,
  parseEdge
} from '../../src/main/core/panelWheel'
import { wheelSettings, defaults } from '../../src/shared/wheelSettings'
const p = { x: -160, y: 720 }
it('selects an exact application profile and preserves intentionally empty slots', () => {
  const slots = Array(8).fill(null)
  const data = wheelProfiles({ 'editor.exe': slots, 'bad.exe': [null], '': slots })
  expect(data[appKey('C:\\test\\EDITOR.EXE')]).toEqual(slots)
  expect(data[appKey('editor2')]).toBeUndefined()
  expect(Object.keys(data)).toEqual(['editor.exe'])
  expect(mouseSettings(300, ['编辑器.exe', 'Blender', 'blender.exe'])).toEqual(
    Buffer.from('\0编辑器.exe|blender.exe\n\x1e')
  )
  expect(mouseSettings(400, [])).toEqual(Buffer.from([0, 10, 40]))
})
const pointer = () => ({
  origin: p,
  press: p,
  outer: 140,
  radius: 38,
  entered: false,
  selected: -1,
  retained: false,
  since: 0
})
it('keeps center, recognizes the whole painted sector and cancels past its outer rim', () => {
  const state = pointer()
  expect(wheelHit(state, p)).toBe(-1)
  expect(wheelHit(state, { x: -20, y: 720 })).toBe(2)
  expect(wheelHit(state, { x: -19, y: 720 })).toBeNull()
  expect(wheelHit(state, { x: -60, y: 820 })).toBeNull()
})
it('allows entry from a clamped monitor corner but stops at the rim once entered', () => {
  const state = { ...pointer(), press: { x: -310, y: 570 } }
  expect(wheelHit(state, state.press)).toBe(-1)
  expect(wheelHit(state, { x: -280, y: 600 })).toBe(-1)
  expect(wheelHit(state, { x: -240, y: 640 })).toBe(7)
  expect(wheelHit(state, state.press)).toBeNull()
})
it('requires a continuous 350 ms visit after release and resets on center or sector changes', () => {
  const state = pointer()
  expect(dwellReady(state, 2, 100)).toBe(false)
  expect(dwellReady(state, 2, 950)).toBe(false)
  state.retained = true
  dwellReady(state, -1, 990)
  expect(dwellReady(state, 2, 1000)).toBe(false)
  expect(dwellReady(state, 2, 1349)).toBe(false)
  expect(dwellReady(state, 3, 1350)).toBe(false)
  expect(dwellReady(state, -1, 1650)).toBe(false)
  expect(dwellReady(state, 3, 1660)).toBe(false)
  expect(dwellReady(state, 3, 2009)).toBe(false)
  expect(dwellReady(state, 3, 2010)).toBe(true)
})
it('resolves all eight angular directions independently of the outer hit test', () => {
  for (let i = 0; i < 8; i++)
    for (const distance of [42, 110, 2000])
      for (const offset of [-0.45, 0, 0.45]) {
        const a = ((i + offset) * Math.PI) / 4
        expect(
          direction(p, { x: p.x + distance * Math.sin(a), y: p.y - distance * Math.cos(a) })
        ).toBe(i)
      }
  expect(direction(p, p)).toBe(-1)
  expect(direction(p, { x: -123, y: 720 })).toBe(-1)
  expect(direction(p, { x: -122, y: 720 })).toBe(2)
})
it('keeps the ring inside the active display across negative coordinates', () => {
  const area = { x: -1920, y: 0, width: 1920, height: 1040 }
  expect(wheelBounds({ x: -2, y: 1030 }, area)).toEqual({
    x: -304,
    y: 736,
    width: 304,
    height: 304
  })
  expect(wheelBounds({ x: -1918, y: 2 }, area)).toMatchObject({ x: -1920, y: 0 })
})
it('imports grouped items, preserves custom artwork and mode, excludes disabled plugins and keeps independent holes', () => {
  const hot = {
    type: 'panel-hotkey',
    path: 'Win+V',
    name: 'Clipboard',
    panelIcon: 'data:test',
    hotkeyMode: 'global' as const
  }
  const entries = [
    {
      name: 'group',
      isFolder: true,
      items: [{ name: 'disabled', type: 'plugin', path: 'test' }, hot]
    },
    ...Array.from({ length: 10 }, (_, i) => ({ path: String(i), name: String(i) }))
  ]
  const { slots, choices } = wheelLayout(entries, null, new Set(['test']))
  expect(choices).toHaveLength(11)
  expect(slots).toHaveLength(8)
  expect(slots[0]).toEqual(hot)
  expect(wheelLayout([], [null, hot], new Set()).slots.slice(0, 2)).toEqual([null, hot])
  expect(wheelLayout(entries, Array(8).fill(null), new Set()).slots.every((x) => !x)).toBe(true)
  expect(entries[0]).toMatchObject({ isFolder: true })
})
it('rejects obsolete and malformed input and never accepts a path from the helper', () => {
  const n = Date.now()
  for (const kind of ['begin', 'end', 'cancel'])
    expect(parseEdge(kind + ' -3 5 123 ' + n, n)).toEqual({ kind, x: -3, y: 5, owner: 123 })
  for (const bad of [
    'begin 1 2 0 ' + n,
    'begin 1 2 3 ' + (n - 3000),
    'end 0 2 1 ' + n + ' run.exe',
    'launch 1 2 3 ' + n
  ])
    expect(parseEdge(bad, n)).toBeNull()
})
it('holds a highlight across six degrees of jitter at every boundary, including zero', () => {
  for (let i = 0; i < 8; i++)
    for (const sign of [-1, 1]) {
      for (const offset of [22, 23, 28, 29, 33]) {
        const a = ((45 * i + sign * offset) * Math.PI) / 180
        expect(direction(p, { x: p.x + 120 * Math.sin(a), y: p.y - 120 * Math.cos(a) }, i)).toBe(
          offset <= 28 ? i : (i + sign + 8) % 8
        )
      }
      expect(direction(p, { x: p.x, y: p.y + 29 }, i, 30)).toBe(-1)
    }
})
it('uses the displayed center at all four corners and never fires a stationary press', () => {
  for (const diameter of [200, 304, 450]) {
    const area = { x: -1600, y: -300, width: 1600, height: 1000 }
    for (const x of [-1600, -1])
      for (const y of [-300, 699]) {
        const press = { x, y }
        const bounds = wheelBounds(press, area, diameter)
        const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
        expect(direction(center, press, -1, 38, press)).toBe(-1)
        expect(direction(center, { x: x + 2, y: y + 2 }, -1, 38, press)).toBe(-1)
        for (let i = 0; i < 8; i++) {
          const a = (i * Math.PI) / 4,
            r = (diameter - 24) * 0.34
          expect(
            direction(
              center,
              { x: center.x + r * Math.sin(a), y: center.y - r * Math.cos(a) },
              -1,
              38,
              press
            )
          ).toBe(i)
        }
      }
  }
})
it('preserves the v1 defaults and prevents oversized controls on small wheels', () => {
  expect(wheelSettings()).toEqual(defaults)
  expect(wheelSettings({ light: true, opacity: 1, accent: 'url(test)', showName: false })).toEqual({
    ...defaults,
    light: true,
    opacity: 55,
    showName: false
  })
  expect(wheelSettings({ accent: '#ae802e' }).accent).toBe('#ae802e')
  expect(wheelSettings({ holdMs: 4, diameter: 198, deadZone: 80, iconSize: 90 })).toEqual({
    ...defaults,
    holdMs: 150,
    diameter: 200,
    deadZone: 47,
    iconSize: 36
  })
  expect(wheelSettings({ holdMs: 9999, diameter: 455, deadZone: 80, iconSize: 90 })).toEqual({
    ...defaults,
    holdMs: 800,
    diameter: 450,
    deadZone: 80,
    iconSize: 72
  })
  expect(wheelSettings({ holdMs: NaN, diameter: Infinity })).toEqual(defaults)
})

it.each([1, 1.25, 1.5, 1.75, 2])('keeps physical wheel packets aligned at scale %s', (scale) => {
  for (const left of [-1600, 0, 1600]) {
    const area = { x: left, y: -80, width: 1600, height: 900 }
    const anchor = { x: left + 1100, y: 540 }
    const convert = (pixel: typeof p): typeof p => ({
      x: left + Math.round((pixel.x - left) / scale),
      y: Math.round(pixel.y / scale)
    })
    const packet = (kind: string, dx: number): typeof p => {
      const line = `${kind} ${left + (1100 + dx) * scale} ${540 * scale} 33 1700000000000`
      return wheelPoint(parseEdge(line, 1700000000000)!, convert)
    }
    const press = packet('begin', 0)
    const box = wheelBounds(press, area)
    const origin = { x: box.x + 152, y: box.y + 152 }
    expect(origin).toEqual(anchor)
    const state = { ...pointer(), press, origin }
    expect(wheelHit(state, anchor)).toBe(-1)
    expect(wheelHit(state, packet('end', 100))).toBe(2)
    expect(wheelHit(state, packet('end', 144))).toBeNull()
  }
})
