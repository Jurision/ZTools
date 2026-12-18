import { it, expect } from 'vitest'
import { direction, wheelBounds, wheelLayout, parseEdge } from '../../src/main/core/panelWheel'
const p = { x: -160, y: 720 }
it('resolves all eight directions regardless of travel distance and cancels near the press', () => {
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
