import { describe, expect, it } from 'vitest'
import {
  normalizeSuperPanelSize,
  panelPlacement,
  restorePanelPlacement,
  resolveSuperPanelBounds
} from '../../src/main/core/superPanelLayout'

describe('super panel layout in Electron DIP coordinates', () => {
  it('validates the dimension portion independently of position', () => {
    expect(normalizeSuperPanelSize({ width: NaN, height: -5, x: 900 })).toEqual({
      width: 250,
      height: 400
    })
    expect(normalizeSuperPanelSize({ width: 300.4, height: 100 })).toEqual({
      width: 300,
      height: 240
    })
  })

  it('fits negative-coordinate monitors and respects reserved taskbar space', () => {
    expect(
      resolveSuperPanelBounds(
        { x: -10, y: -20 },
        { width: 350, height: 500 },
        { x: -1280, y: -800, width: 1280, height: 760 }
      )
    ).toEqual({ x: -350, y: -540, width: 350, height: 500 })
  })

  it('uses DIP work area directly without multiplying high-DPI dimensions', () => {
    expect(
      resolveSuperPanelBounds(
        { x: 1500, y: 850 },
        { width: 400, height: 500 },
        { x: 0, y: 0, width: 1536, height: 824 }
      )
    ).toEqual({ x: 1136, y: 324, width: 400, height: 500 })
  })

  it('temporarily fits small displays without mutating the preferred size', () => {
    const size = { width: 700, height: 900 }
    expect(
      resolveSuperPanelBounds({ x: 100, y: 100 }, size, { x: 0, y: 0, width: 200, height: 180 })
    ).toEqual({ x: 0, y: 0, width: 200, height: 180 })
    expect(size).toEqual({ width: 700, height: 900 })
    expect(
      resolveSuperPanelBounds({ x: 50, y: 60 }, size, { x: 0, y: 0, width: 1920, height: 1080 })
    ).toEqual({ x: 50, y: 60, width: 700, height: 900 })
  })
})

describe('super panel placement memory', () => {
  const main = { id: 3, workArea: { x: 0, y: 0, width: 1600, height: 960 } }
  const left = { id: 7, workArea: { x: -1200, y: -100, width: 1200, height: 900 } }
  const point = { x: 420, y: 240 }
  const saved = panelPlacement({ x: -850, y: 36, width: 460, height: 440 }, left)

  it('upgrades a legacy size once and ignores later cursor movement', () => {
    const first = restorePanelPlacement(point, { width: 450, height: 450 }, main, [main])
    expect(first.initial).toMatchObject({ ...point, width: 450, height: 450, displayId: 3 })
    expect(restorePanelPlacement({ x: -860, y: 20 }, first.initial, left, [main, left])).toEqual({
      bounds: first.bounds
    })
  })

  it('restores a negative location on its own display, including after a desktop rearrangement', () => {
    expect(restorePanelPlacement(point, saved, main, [main, left]).bounds).toEqual({
      x: -850,
      y: 36,
      width: 460,
      height: 440
    })
    const moved = { id: left.id, workArea: { x: 1600, y: 30, width: 1200, height: 900 } }
    expect(restorePanelPlacement(point, saved, main, [main, moved]).bounds).toEqual({
      x: 1950,
      y: 166,
      width: 460,
      height: 440
    })
  })

  it('keeps the preferred location and size on monitor loss, then fits the reconnected screen', () => {
    const small = { id: 7, workArea: { x: -640, y: 0, width: 640, height: 400 } }
    expect(restorePanelPlacement(point, saved, main, [main])).toEqual({
      bounds: { ...point, width: 460, height: 440 }
    })
    expect(restorePanelPlacement(point, saved, main, [main, small])).toEqual({
      bounds: { x: -460, y: 0, width: 460, height: 400 }
    })
    expect(restorePanelPlacement(point, saved, main, [main, left]).bounds).toEqual({
      x: -850,
      y: 36,
      width: 460,
      height: 440
    })
  })

  it('rejects invalid locations without losing valid dimensions or saving a temporary size cap', () => {
    for (const bad of [null, NaN, Number.POSITIVE_INFINITY, '0']) {
      const state = restorePanelPlacement(point, { ...saved, x: bad, width: 1900 }, main, [
        main,
        left
      ])
      expect(state.bounds).toEqual({ x: 0, y: point.y, width: 1600, height: 440 })
      expect(state.initial?.width).toBe(1900)
    }
  })
})
