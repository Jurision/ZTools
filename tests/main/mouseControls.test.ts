import { it, expect } from 'vitest'
import { mousePrefs, voiceKey, shortcutWarnings, mouseKey } from '../../src/shared/mouseControls'
import {
  mouseSettings,
  wheelProfiles,
  wheelLayout,
  wheelPages,
  parseEdge,
  dwellReady
} from '../../src/main/core/panelWheel'
it('normalizes helper modes and keeps legacy settings and exclusion frames compatible', () => {
  const p = mousePrefs({
    copyMs: 1034,
    dwellMs: 0,
    tapVoice: false,
    swap: true,
    voice: 'Ctrl+Win+B'
  })
  expect(p.copyMs).toBe(1000)
  expect(voiceKey('Ctrl+Ctrl+B')).toBeUndefined()
  expect(voiceKey('A')).toBeUndefined()
  expect(mouseSettings(300, ['编辑器'], p).toString()).toBe(
    '\x00?1000,0,1,1,Win+Ctrl+B|编辑器.exe\n\x1e'
  )
  expect(mousePrefs({ voice: 'invalid' }).voice).toBe('Win+Ctrl+A')
  const state = {
    origin: { x: 0, y: 0 },
    press: { x: 0, y: 0 },
    outer: 120,
    radius: 38,
    entered: true,
    selected: 1,
    since: 0,
    retained: true
  }
  expect(dwellReady(state, 1, 2000, p.dwellMs)).toBe(false)
  expect(dwellReady(state, 1, 449, 450)).toBe(false)
  expect(dwellReady(state, 1, 450, 450)).toBe(true)
})
it('checks panel groups, profiles, plugin and helper collisions without warning for shared outbound actions', () => {
  const hot = (path: string) => ({ path, type: 'panel-hotkey', name: 'action' })
  const panel = [{ isFolder: true, items: [hot('Win+V'), hot('Ctrl+Shift+F10')] }]
  const issues = shortcutWarnings({
    [mouseKey]: { voice: 'Ctrl+Win+B' },
    'super-panel-pinned': panel,
    'super-panel-wheel-profiles-v1': { 'demo.exe': [hot('Win+V'), hot('Win+Ctrl+B')] },
    'app-shortcuts': [{ shortcut: 'Control+Space' }],
    'global-shortcuts': [{ shortcut: 'Shift+Ctrl+T' }]
  })
  expect(issues).toHaveLength(4)
  expect(issues.join(' ')).toContain('demo.exe')
  expect(issues.join(' ')).not.toContain('V+WIN')
})
it('keeps live folder identity, hides disabled children and supports bounded profile pages', () => {
  const items = Array.from({ length: 10 }, (_, i) => ({
    name: String(i),
    type: 'plugin',
    path: String(i)
  }))
  const group = { id: 'id', name: 'Live', isFolder: true, items }
  const saved = [{ id: 'id', name: 'Old', isFolder: true }, ...Array(15).fill(null)]
  const { slots } = wheelLayout([group], saved, new Set(['1']))
  expect(slots[0]?.name).toBe('Live')
  expect(wheelPages(slots[0]!.items!)[1][0]?.name).toBe('9')
  expect(wheelLayout([], saved, new Set()).slots[0]).toBeNull()
  expect(Object.keys(wheelProfiles({ 'a.exe': slots, 'b.exe': Array(72).fill(null) }))).toEqual([
    'a.exe'
  ])
  const now = Date.now()
  expect(parseEdge('prev 0 0 1 ' + now, now)?.kind).toBe('prev')
  expect(parseEdge('next 0 0 1 ' + now, now + 1100)).toBeNull()
})
