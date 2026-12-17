import { recentlyInstalledApps } from '../../src/shared/recentInstallations'
import { frequentlyUsedApps } from '../../src/renderer/src/composables/homeApplications'
import { describe, expect, it } from 'vitest'
import { foldReleaseCopies } from '../../src/main/core/commandScanner/releaseCopies'
import { withInstallTimes } from '../../src/main/core/commandScanner/appInstallTime'
import type { ApplicationIdentity } from '../../src/shared/applicationIdentity'

const firstLink = 'C:/Inventory/' + 'a'.repeat(64) + '.lnk'
const secondLink = 'C:/Inventory/' + 'b'.repeat(64) + '.lnk'
const menu = 'C:/Start/Editor.lnk'
const before: ApplicationIdentity = {
  name: 'Editor',
  path: firstLink,
  sourcePaths: [firstLink],
  targetPath: 'D:/Suite/12.1.0.14000/bin/editor.exe',
  targetProductName: 'Office Suite',
  targetPublisher: 'Publisher',
  installationIdentity: 'registered-suite',
  launchSignature: 'default',
  argumentSignature: 'default'
}
const current: ApplicationIdentity = {
  ...before,
  path: secondLink,
  sourcePaths: [menu, secondLink],
  targetPath: 'D:/Suite/12.1.0.14999/bin/editor.exe'
}

describe('installation continuity', () => {
  it('keeps the date and all retired paths when an old executable is already gone', () => {
    const previous = {
      ...before,
      installedAtMs: 123,
      previousLaunchPaths: ['C:/legacy.lnk'],
      sourcePaths: [menu]
    }
    const [next] = withInstallTimes([{ ...current, installedAtMs: 456 }], [previous], true)
    expect(next.installedAtMs).toBe(123)
    expect(next.previousLaunchPaths).toEqual(expect.arrayContaining([firstLink, 'C:/legacy.lnk']))
    expect(withInstallTimes([current], [next], true)[0]).toEqual(next)
  })

  it('does not promote an undated installation on upgrade, including the old cache and repeated scans', () => {
    const [entry] = foldReleaseCopies([before, { ...current, installedAtMs: 999 }])
    expect(entry.path).toBe(secondLink)
    expect(entry.installedAtMs).toBeUndefined()
    const [next] = withInstallTimes(
      [{ ...current, previousLaunchPaths: [firstLink] }],
      [before],
      true
    )
    expect(next.installedAtMs).toBeUndefined()
    expect(
      withInstallTimes([{ ...current, installedAtMs: 600 }], [next], true)[0].installedAtMs
    ).toBeUndefined()
    expect(
      withInstallTimes([current], [{ ...before, sourcePaths: [menu] }], true)[0].installedAtMs
    ).toBeUndefined()
  })

  it('preserves an earlier date across an in-place update without pushing an old undated app to today', () => {
    const prior = { ...current, targetVersion: '1.0' }
    const update = { ...current, targetVersion: '2.0', installedAtMs: 500 }
    expect(withInstallTimes([update], [prior], true)[0].installedAtMs).toBeUndefined()
    expect(withInstallTimes([update], [prior], false, false)[0].installedAtMs).toBeUndefined()
    expect(
      withInstallTimes([update], [{ ...prior, installedAtMs: 100 }], true)[0].installedAtMs
    ).toBe(100)
    expect(withInstallTimes([update], [current], true)[0].installedAtMs).toBe(500)
  })

  it('keeps dates and usage of registered EXEs without links only across unique full snapshots', () => {
    const direct = (entry: ApplicationIdentity): ApplicationIdentity => ({
      ...entry,
      path: entry.targetPath!,
      sourcePaths: [],
      launchSignature: undefined,
      argumentSignature: undefined
    })
    const old = { ...direct(before), installedAtMs: 12 }
    const next = direct(current)
    const [updated] = withInstallTimes([next], [old], true)
    expect(updated.installedAtMs).toBe(12)
    expect(updated.previousLaunchPaths).toEqual([old.path])
    expect(
      frequentlyUsedApps([updated], [{ path: old.path, type: 'app', useCount: 4, lastUsed: 5 }])
    ).toEqual([updated])
    expect(foldReleaseCopies([old, next])).toHaveLength(2)
    expect(withInstallTimes([old, next], [old], true)[1].installedAtMs).toBeGreaterThan(12)
    expect(withInstallTimes([next], [old], true, false)[0].previousLaunchPaths).toBeUndefined()
    expect(
      withInstallTimes([next], [{ ...old, installationIdentity: 'other' }], true)[0]
        .previousLaunchPaths
    ).toBeUndefined()
    expect(
      withInstallTimes([next], [{ ...old, targetPublisher: 'other' }], true)[0].previousLaunchPaths
    ).toBeUndefined()
  })

  it('retains two independent installations and dates genuine additions', () => {
    const active = { ...before, sourcePaths: ['C:/Desktop/Side.lnk'], installedAtMs: 12 }
    expect(foldReleaseCopies([active, current])).toEqual([active, current])
    const dated = withInstallTimes([active, current], [active], true)
    expect(dated[1].installedAtMs).toBeGreaterThan(12)
    expect(dated[1].previousLaunchPaths).toBeUndefined()
    expect(withInstallTimes([current], [], false)[0].installedAtMs).toBeUndefined()
    expect(withInstallTimes([current], [], true)[0].installedAtMs).toBeGreaterThan(0)
  })

  it('does not migrate another version during a partial inventory or an ambiguous rollback', () => {
    const old = { ...before, installedAtMs: 11 }
    const sibling = {
      ...before,
      path: 'C:/Inventory/' + 'c'.repeat(64) + '.lnk',
      targetPath: 'D:/Suite/14.0.0/bin/editor.exe',
      installedAtMs: 10
    }
    expect(withInstallTimes([current], [old], true, false)[0].previousLaunchPaths).toBeUndefined()
    expect(withInstallTimes([current], [old, sibling], true)[0].previousLaunchPaths).toBeUndefined()
    expect(withInstallTimes([current], [old, sibling], true)[0].installedAtMs).toBeGreaterThan(11)
  })

  it('does not substitute a new component for another component via the menu name', () => {
    const changed = { ...current, targetPath: 'D:/Suite/12.1.0.14999/bin/other.exe' }
    expect(
      withInstallTimes([changed], [{ ...before, sourcePaths: [menu], installedAtMs: 10 }], true)[0]
        .installedAtMs
    ).toBeGreaterThan(10)
  })

  it.each(['12.1.0.14999', 'v2.3.0', '2.7'])(
    'reconciles a unique registered version directory %s',
    (folder) => {
      const next = { ...current, targetPath: 'D:/Suite/' + folder + '/bin/editor.exe' }
      const input = [
        { ...before, installedAtMs: 100 },
        { ...next, installedAtMs: 200 }
      ]
      const folded = foldReleaseCopies(input)
      expect(folded).toEqual([{ ...next, installedAtMs: 100, previousLaunchPaths: [firstLink] }])
      expect(foldReleaseCopies(input.reverse())).toEqual(folded)
      expect(foldReleaseCopies(folded)).toEqual(folded)
    }
  )

  it('requires evidence of one registration, one current owner and the same component', () => {
    for (const changes of [
      { installationIdentity: 'second' },
      { targetPublisher: 'Other' },
      { argumentSignature: 'profile2' },
      { runAsAdmin: true },
      { targetPath: 'D:/Suite/12.1.0.1/bin/calc.exe' },
      { name: 'Editor Preview' },
      { webApplicationIdentity: 'host:profile' },
      { targetPath: 'E:/Suite/12.1.0.1/bin/editor.exe' },
      { sourcePaths: ['C:/User/Desktop/Editor.lnk'] }
    ])
      expect(foldReleaseCopies([{ ...before, ...changes }, current])).toHaveLength(2)
    for (const owner of [undefined, ''])
      expect(
        foldReleaseCopies(
          [before, current].map((item) => ({ ...item, installationIdentity: owner }))
        )
      ).toHaveLength(2)
    expect(foldReleaseCopies([before, { ...current, sourcePaths: [secondLink] }])).toHaveLength(2)
    expect(
      foldReleaseCopies(
        [before, current].map((item, i) => ({
          ...item,
          targetPath: 'D:/Suite/' + (2024 + i) + '/editor.exe'
        }))
      )
    ).toHaveLength(2)
  })
})

describe('installation list only', () => {
  it('keeps helpers searchable and available to usage ranking while hiding their role in latest installs', () => {
    const actions = [
      '配置工具',
      '检查更新',
      '卸载应用',
      'Suite 配置工具',
      'Configure Suite',
      'Suite Configuration',
      'Suite User Guide',
      'Repair Suite',
      'Suite Help',
      'Uninstall Suite'
    ]
    const commands = actions.map((name, i) => ({
      name,
      path: 'C:/Tools/' + i + '.exe',
      targetProductName: 'Suite',
      installedAtMs: 99
    }))
    const last = { name: 'Suite', path: 'C:/Suite.exe', installedAtMs: 10 }
    const first = { name: 'Editor', path: 'C:/Editor.exe', installedAtMs: 20 }
    const apps = [last, ...commands, first, { name: 'No date', path: 'D:/Unknown.exe' }]
    expect(recentlyInstalledApps(apps, {}, 100)).toEqual([first, last])
    expect(apps[1]).toBe(commands[0])
    expect(apps.filter((a) => a.name === '配置工具')).toHaveLength(1)
    expect(
      frequentlyUsedApps(apps, [{ type: 'app', useCount: 1, lastUsed: 3, path: commands[0].path }])
    ).toEqual([commands[0]])
  })

  it('keeps independent tools and does not remove an app because of an alias or a substring', () => {
    const apps = [
      'HelpDesk',
      'Update Studio',
      'Studio Tools',
      '配置中心设计器',
      'Installer Pro',
      'Project Configuration',
      'Driver Updater',
      '助手'
    ].map((name, i) => ({
      name,
      path: 'D:/Apps/' + i + '.exe',
      aliases: ['Uninstall'],
      installedAtMs: 50,
      targetProductName: name + ' Application'
    }))
    expect(recentlyInstalledApps(apps, {}, 100)).toEqual(apps)
  })
})
