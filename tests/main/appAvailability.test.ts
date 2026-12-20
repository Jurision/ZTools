import { it, expect, vi } from 'vitest'
import {
  affectedBy,
  inspectRoutes,
  RouteAvailability,
  type PresenceSources
} from '../../src/main/core/commandScanner/appAvailability'
import type { Command } from '../../src/main/core/commandScanner/types'
const launcher = 'D:\\Suite\\Host.exe'
const app: Command = {
  name: 'Reader',
  path: 'D:\\private\\reader.lnk',
  targetPath: launcher,
  sourcePaths: ['C:\\Start\\Docs.lnk'],
  applicationId: JSON.stringify(['androws', launcher, 'VBox', 'org.fixture.reader'])
}
const row = {
  package_name: 'org.fixture.reader',
  engine_name: 'VBox',
  name: 'Reader',
  state: 1003,
  version_name: '1'
}
const peer = {
  ...app,
  path: 'D:\\private\\other.lnk',
  applicationId: JSON.stringify(['androws', launcher, 'VBox', 'org.fixture.other'])
}
const native = { ...app, applicationId: undefined }
const sources: PresenceSources = {
  android: async () => [row],
  packages: () => ['Example_2.0.0.0_x64__vendor'],
  executable: async () => 'present'
}
it('matches shell sources, direct targets and portable folders, not display names', () => {
  expect(affectedBy(app, new Set(['c:\\start\\docs.lnk']))).toBe(true)
  expect(affectedBy(native, new Set(['d:\\suite']))).toBe(true)
  expect(affectedBy(native, new Set(['d:\\suite\\host.exe']))).toBe(true)
  expect(affectedBy(native, new Set(['d:\\suit', 'reader']))).toBe(false)
})
it('checks one inventory per burst; two products sharing an engine are independent', async () => {
  const android = vi.fn(sources.android)
  const status = await inspectRoutes([app, peer], { ...sources, android })
  expect([...status.values()]).toEqual(['present', 'missing'])
  expect(android).toHaveBeenCalledOnce()
})
it('retains apps through unsuccessful uninstall, inaccessible or malformed inventories', async () => {
  const guard = new RouteAvailability()
  for (const android of [
    async () => [{ ...row, state: 2002 }],
    async () => {
      throw Error('locked')
    },
    async () => [{} as typeof row]
  ]) {
    expect((await guard.check([app], { ...sources, android })).changed).toBe(false)
    expect(guard.blocked(app.path)).toBe(false)
  }
  await guard.check([app], { ...sources, android: async () => [{ ...row, state: 2003 }] })
  expect(guard.blocked(app.path)).toBe(true)
  await guard.reconcile([app], sources)
  expect(guard.blocked(app.path)).toBe(false)
})
it('retains a valid native application when a shortcut disappears and restores a replaced executable', async () => {
  const guard = new RouteAvailability()
  await guard.check([native], sources)
  expect(guard.blocked(native.path)).toBe(false)
  await guard.check([native], { ...sources, executable: async () => 'unknown' })
  expect(guard.blocked(native.path)).toBe(false)
  await guard.check([native], { ...sources, executable: async () => 'missing' })
  expect(guard.blocked(native.path.toUpperCase())).toBe(true)
  await guard.reconcile([native], sources)
  expect(guard.blocked(native.path)).toBe(false)
})
it('uses Store package families across versions and rejects incomplete snapshots', async () => {
  const store = { name: 'Example', path: 'uwp:Example_vendor!Viewer' }
  const other = { ...store, path: 'uwp:Other_vendor!Viewer' }
  const packages = vi.fn(sources.packages)
  expect([...(await inspectRoutes([store, other], { ...sources, packages })).values()]).toEqual([
    'present',
    'missing'
  ])
  expect(packages).toHaveBeenCalledOnce()
  for (const invalid of [[], ['invalid']]) {
    expect(
      (await inspectRoutes([store], { ...sources, packages: () => invalid })).get(store.path)
    ).toBe('unknown')
  }
})
it('does not let a delayed read remove an app installed again or revive a removed route', async () => {
  const guard = new RouteAvailability()
  let resolve!: (rows: (typeof row)[]) => void
  const old = guard.check([app], {
    ...sources,
    android: () =>
      new Promise((done) => {
        resolve = done
      })
  })
  await guard.check([app], sources)
  resolve([])
  expect((await old).changed).toBe(false)
  expect(guard.blocked(app.path)).toBe(false)
  const late = guard.check([app], {
    ...sources,
    android: () =>
      new Promise((done) => {
        resolve = done
      })
  })
  await guard.check([app], { ...sources, android: async () => [] })
  resolve([row])
  await late
  expect(guard.blocked(app.path)).toBe(true)
})
