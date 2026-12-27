import { expect, it } from 'vitest'
import { recentlyInstalledApps } from '../../src/shared/recentInstallations'
import { wheelLayout, wheelPages } from '../../src/main/core/panelWheel'
it('isolates corrections from launch catalog and history', () => {
  const now = Date.now(),
    app = { name: 'Example', path: 'Example.exe', installedAtMs: now }
  const list = (v: number | 'hide' | 'update', showAppUpdates = false) =>
    recentlyInstalledApps([app], { showAppUpdates }, now, { 'example.exe': v })
  expect(list('update')).toEqual([])
  expect(list('update', true)[0]).toMatchObject({ installDisplay: 'update' })
  expect(list('hide')).toEqual([])
  expect(list(now - 90 * 86400000)).toEqual([])
  expect(list(now)).toHaveLength(1)
  expect(app.installedAtMs).toBe(now)
})
it('keeps exact child positions and restores a reenabled plugin', () => {
  const items = [
    { name: 'A', path: 'a', type: 'plugin' },
    null,
    { name: 'B', path: 'b' },
    null,
    null,
    null,
    null,
    null
  ]
  const root = [
    { isFolder: true, name: 'Group', path: 'wheel-local:', items },
    null,
    null,
    null,
    null,
    null,
    null,
    null
  ]
  const group = wheelLayout([], root, new Set(['a'])).slots[0]
  expect(wheelPages(group?.items || [])[0]).toEqual([
    null,
    null,
    items[2],
    null,
    null,
    null,
    null,
    null
  ])
  expect(wheelLayout([], root, new Set()).slots[0]?.items).toEqual(items)
})
