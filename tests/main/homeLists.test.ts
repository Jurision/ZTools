import { expect, it } from 'vitest'
import { homeWindow } from '../../src/renderer/src/components/common/homeWindow'
import { normalizeHomeRows } from '../../src/shared/homeLists'
import {
  registeredInstallTime,
  withInstallTimes
} from '../../src/main/core/commandScanner/appInstallTime'
import { frequentlyUsedApps } from '../../src/renderer/src/composables/homeApplications'

it('keeps initial order and covers every item once in the horizontal grid, including partial tails', () => {
  for (const rows of [1, 2, 3, 4]) {
    for (let count = 9 * rows + 1; count <= 9 * rows + 21; count++) {
      const apps = Array.from({ length: count }, (_, i) => i)
      expect(homeWindow(apps, rows, 0).flat()).toEqual(apps.slice(0, 9 * rows))
      const limit = Math.ceil(count / rows) - 9
      const seen = new Set<number>()
      for (let col = 0; col <= limit; col++) {
        const page = homeWindow(apps, rows, col).flat()
        expect(new Set(page).size).toBe(page.length)
        page.forEach((index) => seen.add(index))
        if (col < limit) {
          const partial = homeWindow(apps, rows, col, 10)
          expect(partial.map((row) => row.slice(1))).toEqual(homeWindow(apps, rows, col + 1))
        }
      }
      expect(seen.size).toBe(count)
    }
  }
})

const app = { name: 'Editor', path: 'C:/Start/A.lnk', targetPath: 'C:/Editor/a.exe' }
const registration = { id: 'one', name: 'Editor', root: 'C:/Editor', installDate: '20240123' }

it('accepts only unambiguous, valid local registration dates', () => {
  expect(registeredInstallTime(app, [registration])).toBe(new Date(2024, 0, 23).getTime())
  expect(registeredInstallTime(app, [registration, { ...registration, id: 'two' }])).toBeUndefined()
  for (const installDate of ['20240231', '20990101', '', '20241301']) {
    expect(registeredInstallTime(app, [{ ...registration, installDate }])).toBeUndefined()
  }
  expect(
    registeredInstallTime({ ...app, targetPath: 'C:/EditorPro/app.exe' }, [registration])
  ).toBeUndefined()
})
it('never dates every unknown app on upgrade and preserves known dates after a rescan', () => {
  const old = { ...app, installedAtMs: 1500 }
  const fresh = {
    name: 'Other',
    path: 'uwp:Store!App',
    installedAtMs: undefined as number | undefined
  }
  expect(withInstallTimes([app, fresh], [], false)).toEqual([app, fresh])
  const result = withInstallTimes([app, fresh], [old], true)
  expect(result[0]).toEqual(old)
  expect(result[1]).toMatchObject({ installedAtMs: expect.any(Number) })
  expect(withInstallTimes([app, fresh], result, true)).toEqual(result)
  expect(withInstallTimes([{ ...old, installedAtMs: 5000 }], [old], true)).toEqual([old])
})
it('combines alternate entries and breaks usage ties by recency without counting a path twice', () => {
  const first = { ...app, sourcePaths: [app.path, 'C:/Other.lnk'] }
  const second = { name: 'Second', path: 'D:/Second.exe' }
  const stats = [
    { type: 'app', path: first.path, lastUsed: 1, useCount: 2 },
    { type: 'app', path: 'c:/other.lnk', lastUsed: 2, useCount: 3 },
    { type: 'app', path: second.path, lastUsed: 3, useCount: 5 },
    { type: 'plugin', path: first.path, lastUsed: 4, useCount: 10 }
  ]
  expect(frequentlyUsedApps([first, second, { name: 'Unused', path: 'z' }], stats)).toEqual([
    second,
    first
  ])
  expect(frequentlyUsedApps([first, second], stats.slice(0, 2))).toEqual([first])
})
it('keeps old preferences and validates the three row limits separately', () => {
  expect(normalizeHomeRows({ recentRows: 4 })).toEqual({
    recentRows: 4,
    installedRows: 2,
    frequentRows: 2
  })
  expect(normalizeHomeRows({ recentRows: 0, installedRows: 3, frequentRows: 5 })).toEqual({
    recentRows: 2,
    installedRows: 3,
    frequentRows: 2
  })
})
