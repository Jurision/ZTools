import { expect, it } from 'vitest'
import { homeWindow } from '../../src/renderer/src/components/common/homeWindow'
import { normalizeHomeRows } from '../../src/shared/homeLists'
import {
  registeredInstallTime,
  withInstallTimes
} from '../../src/main/core/commandScanner/appInstallTime'
import { foldReleaseCopies } from '../../src/main/core/commandScanner/releaseCopies'
import {
  frequentlyUsedApps,
  uniqueHomeApps
} from '../../src/renderer/src/composables/homeApplications'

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
it('uses real application history only, including retired routes, and counts a duplicate alias once', () => {
  const current = {
    ...app,
    previousLaunchPaths: ['D:/retired.lnk'],
    sourcePaths: [app.path, 'C:/Shortcut.lnk']
  }
  const other = { name: 'Separate', path: 'D:/Separate.exe' }
  const history = [
    { type: 'direct', subType: 'app', path: 'd:/RETIRED.lnk', useCount: 8, lastUsed: 1 },
    { type: 'app', path: 'C:/Shortcut.lnk', useCount: 1, lastUsed: 1 },
    { type: 'direct', subType: 'app', path: other.path, useCount: 8, lastUsed: 2 },
    ...['plugin', 'builtin', 'file', 'direct'].map((type) => ({
      type,
      subType: 'system-setting',
      path: other.path,
      useCount: 100,
      lastUsed: 9
    })),
    { type: 'direct', subType: 'app', path: 'C:/removed.exe', useCount: 99, lastUsed: 9 }
  ]
  const apps = uniqueHomeApps([current, { ...current }, other])
  expect(frequentlyUsedApps(apps, history)).toEqual([current, other])
  expect(frequentlyUsedApps(apps, [])).toEqual([])
})

it.each(['releases/20261217-040657', 'builds/1.2.3', 'app-4.2.0', 'versions/v2.0.4'])(
  'folds only archived copies with one current route in %s',
  (folder) => {
    const link = (id: string) => 'C:/Inventory/' + id.repeat(64) + '.lnk'
    const executable = (release: string) => 'D:/Editor/' + release + '/bin/editor.exe'
    const old = {
      name: 'Editor',
      path: link('a'),
      targetPath: executable(folder),
      launchSignature: 'default',
      argumentSignature: 'default',
      sourcePaths: [link('a')],
      targetProductName: 'Editor',
      targetPublisher: 'Publisher',
      installedAtMs: 100
    }
    const current = {
      ...old,
      path: link('b'),
      targetPath: executable(folder.replace(/\d+$/, '999999')),
      sourcePaths: ['C:/Start/Editor.lnk'],
      installedAtMs: 200
    }
    const next = foldReleaseCopies([current, old])
    expect(next).toEqual([{ ...current, installedAtMs: 100, previousLaunchPaths: [old.path] }])
    expect(foldReleaseCopies(next)).toEqual(next)
    expect(
      withInstallTimes([{ ...current, previousLaunchPaths: [old.path] }], [old], true)[0]
        .installedAtMs
    ).toBe(100)
    for (const changes of [
      { sourcePaths: ['D:/Desktop/Editor.lnk'] },
      { installationIdentity: 'another' },
      { targetPublisher: 'Other publisher' },
      { targetProductName: 'Another product' },
      { argumentSignature: 'another-profile' },
      { targetPath: old.targetPath.replace('D:/', 'E:/') },
      { name: 'Editor Beta' },
      { path: 'C:/independent.lnk' },
      { targetPublisher: undefined }
    ]) {
      expect(foldReleaseCopies([current, { ...old, ...changes }])).toHaveLength(2)
    }
    expect(foldReleaseCopies([{ ...current, sourcePaths: [] }, old])).toHaveLength(2)
  }
)

it('selects the live route after six retained upgrades, rollbacks and subsequent reinstallation', () => {
  const releases: import('../../src/shared/applicationIdentity').ApplicationIdentity[] = Array.from(
    { length: 7 },
    (_, index) => ({
      name: 'Note Maker',
      path: 'C:/private/' + String(index).repeat(64) + '.lnk',
      targetPath: 'D:/Portable/releases/20261217-00000' + index + '/win-unpacked/Notes.exe',
      targetProductName: 'Note Maker',
      targetPublisher: 'Publisher',
      launchSignature: 'default',
      installedAtMs: index === 0 ? 10 : 100 + index,
      sourcePaths: index === 3 ? ['C:/Start/Notes.lnk'] : []
    })
  )
  const original = foldReleaseCopies(releases)
  expect(original).toHaveLength(1)
  expect(original[0].path).toBe(releases[3].path)
  expect(original[0].installedAtMs).toBe(10)
  expect(original[0].previousLaunchPaths).toHaveLength(6)
  const history = releases.map(({ path }) => ({
    type: 'direct',
    subType: 'app',
    path,
    lastUsed: 2,
    useCount: 1
  }))
  const other = { name: 'Independent', path: 'D:/Independent.exe' }
  history.push({ type: 'direct', subType: 'app', path: other.path, lastUsed: 4, useCount: 6 })
  expect(frequentlyUsedApps([...original, other], history)).toEqual([...original, other])
  // A new independent shortcut regains its own count instead of inflating the aggregate.
  expect(frequentlyUsedApps([...original, other, releases[2]], history)).toEqual([
    other,
    ...original,
    releases[2]
  ])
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
