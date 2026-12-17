import { describe, expect, it } from 'vitest'
import { getStorageScopeForKey, isAccountSyncDoc } from '../../src/main/core/storage/storageRouting'
import {
  advanceInstallHistory,
  applyInstallHistory,
  isInstallHistory,
  INSTALL_HISTORY_KEY
} from '../../src/main/core/commandScanner/installHistory'
import { attachInstallMetadata } from '../../src/main/core/commandScanner/installMetadata'
import { normalizeHomePreferences } from '../../src/shared/homeLists'
import {
  applicationTooltip,
  inlineApplicationDetail
} from '../../src/shared/applicationPresentation'
import {
  recentlyInstalledApps,
  isIndependentApplication
} from '../../src/shared/recentInstallations'
import type { ApplicationIdentity } from '../../src/shared/applicationIdentity'

const now = new Date(2026, 11, 17, 12).getTime()
const minute = 60_000
const day = 86_400_000
const baseline = { now: now - 15 * day }
const editor: ApplicationIdentity = {
  name: 'Editor',
  path: 'D:/Suite/Editor.exe',
  targetVersion: '1.2'
}
const fresh: ApplicationIdentity = {
  name: 'Canvas',
  path: 'D:/Canvas/Canvas.exe',
  targetVersion: '8.0'
}
const updated = { ...editor, targetVersion: '1.3' }
const upgrades = { showAppUpdates: true }
const empty = advanceInstallHistory(undefined, [], baseline)
const original = advanceInstallHistory(undefined, [editor], baseline)

describe('independent installation timeline', () => {
  it('keeps version metadata on this device and out of account synchronization', () => {
    expect(getStorageScopeForKey('ZTOOLS/' + INSTALL_HISTORY_KEY)).toBe('device')
    expect(isAccountSyncDoc('ZTOOLS/' + INSTALL_HISTORY_KEY)).toBe(false)
    expect(JSON.stringify(original)).not.toContain('Editor')
  })

  it.each([
    ['2.22.1.0', '2.22.1'],
    ['v3.8+abc123', '3.8.0+de34'],
    ['1, 0, 0, 0', '1.0'],
    ['1.0', '0.0.0.0']
  ])('does not mistake PE formatting %s and %s for an update', (before, after) => {
    const initial = advanceInstallHistory(
      undefined,
      [{ ...editor, targetVersion: before }],
      baseline
    )
    const next = advanceInstallHistory(initial, [{ ...editor, targetVersion: after }], { now })
    expect(next.records[0].updated).toBeUndefined()
  })

  it('does not compare installer-only and binary versions but recognizes later binary changes', () => {
    const next = advanceInstallHistory(
      original,
      [{ ...editor, targetVersion: undefined, installVersion: '2026.1' }],
      { now: now - 2 * minute }
    )
    expect(next.records[0].updated).toBeUndefined()
    const restored = advanceInstallHistory(next, [editor], { now: now - minute })
    expect(restored.records[0].updated).toBeUndefined()
    expect(advanceInstallHistory(restored, [updated], { now }).records[0].updated).toBe(now)
  })

  it('ignores a new shortcut to an old emulator package and estimates an independent new package', () => {
    const packages = ['com.example.old', 'com.example.new'].map((id, index) => ({
      ...editor,
      path: id + '.lnk',
      applicationId: JSON.stringify(['androws', 'device', 'profile', id]),
      targetPath: 'C:/Tools/AndrowsLauncher.exe',
      installEvidenceMs: index === 0 ? now - 40 * day : now - day
    }))
    const result = advanceInstallHistory(empty, packages, { now })
    const apps = recentlyInstalledApps(applyInstallHistory(packages, result), upgrades, now)
    expect(apps.map((a) => a.path)).toEqual(['com.example.new.lnk'])
    expect(applicationTooltip(apps[0])).toContain('估计安装于')
  })

  it('only attributes a browser upgrade to the browser, not to a web shortcut', () => {
    const browser = {
      ...editor,
      path: 'D:/chrome.exe',
      name: 'Browser Dev',
      targetProductName: 'Browser',
      argumentSignature: 'signed'
    }
    const web = {
      ...browser,
      name: 'Canvas',
      path: 'C:/Canvas.lnk',
      targetPath: browser.path,
      argumentSignature: 'canvas'
    }
    const start = advanceInstallHistory(undefined, [browser, web], baseline)
    const apps = [browser, web].map((a) => ({ ...a, targetVersion: '2.0' }))
    const latest = advanceInstallHistory(start, apps, { now })
    expect(
      recentlyInstalledApps(applyInstallHistory(apps, latest), upgrades, now).map((a) => a.name)
    ).toEqual(['Browser Dev'])
  })

  it('does not lend a verified event to a new edition sharing an ambiguous registration during partial scans', () => {
    const product = { ...editor, installationIdentity: 'vendor', targetPath: editor.path }
    const second = {
      ...product,
      path: 'D:/Portable/Editor.exe',
      targetPath: 'D:/Portable/Editor.exe'
    }
    const history = advanceInstallHistory(empty, [product], { now })
    const result = applyInstallHistory([second, product], history)
    expect(result[0].installActivity).toEqual({})
    expect(result[1].installActivity?.detected).toBe(now)
  })

  it('uses an existing cache as a baseline and never treats scanner migration as a new install', () => {
    const old = { ...editor, installedAtMs: now, sourcePaths: ['D:/NewLink.lnk'] }
    const history = advanceInstallHistory(original, [old], { now })
    expect(recentlyInstalledApps(applyInstallHistory([old], history), upgrades, now)).toEqual([])
    expect(recentlyInstalledApps(applyInstallHistory([old]), upgrades, now)).toEqual([])
    expect(original.records[0].detected).toBeUndefined()
  })

  it('orders newly installed apps before opt-in updates, without mutating the search/history rows', () => {
    const installed = advanceInstallHistory(original, [editor, fresh], { now: now - day })
    const latest = advanceInstallHistory(installed, [updated, fresh], { now })
    const apps = applyInstallHistory([updated, fresh], JSON.parse(JSON.stringify(latest)))
    expect(recentlyInstalledApps(apps, {}, now).map((a) => a.name)).toEqual(['Canvas'])
    const all = recentlyInstalledApps(apps, upgrades, now)
    expect(all.map((a) => a.installDisplay)).toEqual(['new', 'update'])
    expect(applicationTooltip(all[1])).toContain('1.2 → 1.3')
    expect(applicationTooltip(all[1])).toContain('发现更新')
    expect(apps.every((a) => !a.installDisplay)).toBe(true)
    expect(advanceInstallHistory(latest, [updated, fresh], { now: now + minute }).records).toEqual(
      latest.records
    )
  })

  it('retains the original date through a later version and does not move on date-only repair', () => {
    const dated = { ...editor, installedAtMs: new Date(2026, 11, 5).getTime() }
    const first = advanceInstallHistory(empty, [dated], { now: now - 10 * day })
    const refreshed = advanceInstallHistory(first, [{ ...dated, installedAtMs: now }], {
      now: now - minute
    })
    expect(refreshed.records[0].installed).toBe(dated.installedAtMs)
    expect(refreshed.records[0].updated).toBeUndefined()
    const history = advanceInstallHistory(refreshed, [updated], { now })
    expect(history.records[0]).toMatchObject({ installed: dated.installedAtMs, updated: now })
    expect(recentlyInstalledApps(applyInstallHistory([updated], history), {}, now)).toHaveLength(0)
  })

  it('compares by resolved identity even when a shortcut is moved or recreated', () => {
    const link = {
      ...editor,
      targetPath: editor.path,
      path: 'C:/New/Link.lnk',
      launchSignature: 'default'
    }
    const result = advanceInstallHistory(original, [link], { now })
    expect(result.records).toHaveLength(1)
    expect(result.records[0].detected).toBeUndefined()
  })

  it('only marks reinstall after confirmed absence across complete scans', () => {
    const absent = advanceInstallHistory(original, [], { now: now - 15 * minute })
    const transient = advanceInstallHistory(absent, [updated], { now: now - 14 * minute })
    expect(transient.records[0]).toMatchObject({ updated: now - 14 * minute })
    expect(transient.records[0].detected).toBeUndefined()
    const removed = advanceInstallHistory(absent, [], { now: now - 10 * minute })
    expect(removed.records[0].removed).toBeTruthy()
    expect(applyInstallHistory([editor], removed)[0].installActivity).toEqual({})
    const restored = advanceInstallHistory(removed, [editor], { now })
    expect(restored.records[0]).toMatchObject({ detected: now, reinstalled: true })
    const replay = advanceInstallHistory(absent, [], { now: now - 10 * minute, replay: true })
    expect(replay.records[0].removed).toBeUndefined()
    expect(advanceInstallHistory(removed, [], { now: now + 181 * day }).records).toHaveLength(0)
  })

  it('tracks package updates without treating a Store-only scan as a Win32 uninstall', () => {
    const store: ApplicationIdentity = { name: 'Reader', path: 'uwp:Reader.App_xyz!Main' }
    const first = advanceInstallHistory(original, [store], {
      now: now - day,
      scope: 'store',
      packages: ['Reader.App_1.0.0.0_x64__xyz']
    })
    const next = advanceInstallHistory(first, [store], {
      now,
      scope: 'store',
      packages: ['Reader.App_1.1.0.0_x64__xyz']
    })
    expect(next.native).toBe(original.native)
    expect(next.records.find((r) => !r.store)).toEqual(original.records[0])
    expect(next.records.find((r) => r.store)).toMatchObject({
      version: '1.1.0.0',
      from: '1.0.0.0',
      updated: now
    })
    const nativeOnly = advanceInstallHistory(next, [editor], { now, scope: 'native' })
    expect(nativeOnly.records.find((r) => r.store)?.missing).toBeUndefined()
  })

  it('preserves a versioned release family while retaining two live independent versions', () => {
    const previous = {
      ...editor,
      targetPublisher: 'Vendor',
      targetProductName: 'Editor',
      installationIdentity: 'owner',
      path: 'D:/Suite/app-1.2/Editor.exe',
      targetPath: 'D:/Suite/app-1.2/Editor.exe'
    }
    const current = {
      ...previous,
      targetVersion: '1.3',
      path: 'D:/Suite/app-1.3/Editor.exe',
      targetPath: 'D:/Suite/app-1.3/Editor.exe'
    }
    const history = advanceInstallHistory(undefined, [previous], baseline)
    const single = advanceInstallHistory(history, [current], { now })
    expect(single.records).toHaveLength(1)
    expect(single.records[0].updated).toBe(now)
    for (const apps of [
      [current, previous],
      [previous, current]
    ]) {
      const parallel = advanceInstallHistory(history, apps, { now })
      expect(parallel.records).toHaveLength(2)
      expect(
        recentlyInstalledApps(applyInstallHistory(apps, parallel), {}, now).map((a) => a.path)
      ).toEqual([current.path])
    }
  })

  it('does not conflate Android packages or inherit browser version changes in web apps', () => {
    const hosted = ['Canvas', 'Notes'].map((name, i) => ({
      name,
      path: name + '.lnk',
      targetPath: 'D:/Browser/chrome_proxy.exe',
      argumentSignature: 'hash' + i,
      targetVersion: '101',
      installedAtMs: now
    }))
    const android = {
      name: 'Maps',
      path: 'C:/Apps/Maps.lnk',
      targetPath: 'D:/Android/AndrowsLauncher.exe',
      applicationId: '["androws","one","instance","maps"]',
      targetVersion: '1.1'
    }
    const start = advanceInstallHistory(undefined, [...hosted, android], baseline)
    const next = [
      ...hosted.map((a) => ({ ...a, targetVersion: '102' })),
      { ...android, targetVersion: '1.2' },
      {
        ...android,
        name: 'Video',
        path: 'C:/Apps/Video.lnk',
        applicationId: '["androws","one","instance","video"]'
      }
    ]
    const history = advanceInstallHistory(start, next, { now })
    expect(
      recentlyInstalledApps(applyInstallHistory(next, history), upgrades, now).map((a) => a.name)
    ).toEqual(['Video', 'Maps'])
  })

  it('does not promote legacy registrations or preexisting releases on discovery', () => {
    const legacy = { ...editor, installedAtMs: now - 40 * day }
    const retired = { ...fresh, previousLaunchPaths: ['C:/Restarted.lnk'] }
    const history = advanceInstallHistory(empty, [legacy, retired], { now })
    expect(history.records.every((record) => !record.detected)).toBe(true)
  })

  it('uses only dates belonging to the original detection window when repairing history', () => {
    const first = advanceInstallHistory(empty, [editor, fresh], { now: now - 5 * day })
    const fixed = advanceInstallHistory(
      first,
      [
        { ...editor, installedAtMs: now - day },
        { ...fresh, installedAtMs: new Date(2026, 11, 10).getTime() }
      ],
      { now }
    )
    expect(fixed.records[0].installed).toBeUndefined()
    expect(fixed.records[1].installed).toBe(new Date(2026, 11, 10).getTime())
  })

  it('bounds saved identity data and rejects incomplete or unsafe seeds', () => {
    expect(isInstallHistory(JSON.parse(JSON.stringify(original)))).toBe(true)
    expect(JSON.stringify(original)).not.toContain('Editor')
    expect(isInstallHistory({ ...empty, records: [null] })).toBe(false)
    expect(
      isInstallHistory({ ...empty, records: [{ ...original.records[0], keys: ['untrusted'] }] })
    ).toBe(false)
    expect(isInstallHistory(undefined)).toBe(false)
  })
})

describe('installation view and metadata', () => {
  it('defaults to 30 local calendar days, allows 7/90/all, rejects future times and invalid preferences', () => {
    const dates = [0, 6, 7, 29, 30, 89, 90, 1000, -1]
    const apps = dates.map((d) => ({
      name: String(d),
      path: 'D:/F/' + d + '.exe',
      installedAtMs: new Date(2026, 11, 17 - d).getTime()
    }))
    expect(normalizeHomePreferences({})).toMatchObject({ installDays: 30, showAppUpdates: false })
    expect(
      normalizeHomePreferences({ installDays: 8, showAppUpdates: 'yes' } as any)
    ).toMatchObject({ installDays: 30, showAppUpdates: false })
    expect(recentlyInstalledApps(apps, {}, now)).toEqual(apps.slice(0, 4))
    expect(recentlyInstalledApps(apps, { installDays: 7 }, now)).toEqual(apps.slice(0, 2))
    expect(recentlyInstalledApps(apps, { installDays: 90 }, now)).toEqual(apps.slice(0, 6))
    expect(recentlyInstalledApps(apps, { installDays: 0 }, now)).toEqual(apps.slice(0, 8))
  })

  it('uses observed order as a tie breaker for equal day-only values and filters stale updates', () => {
    const first = { ...editor, installActivity: { installed: now - day, detected: now - minute } }
    const last = { ...fresh, installActivity: { installed: now - day, detected: now - 2 * minute } }
    const expired = { ...editor, installActivity: { updated: now - 36 * day } }
    expect(recentlyInstalledApps([last, expired, first], upgrades, now).map((a) => a.name)).toEqual(
      ['Editor', 'Canvas']
    )
  })

  it.each([
    { name: 'Custom Script', path: 'D:/Python/pythonw.exe', argumentSignature: 'nondefault' },
    { name: 'Command', path: 'D:/Tools/pwsh.exe', argumentSignature: 'encoded' },
    {
      name: 'OS action',
      path: 'D:/Extras/Tool.exe',
      targetProductName: 'Microsoft® Windows® Operating System'
    },
    { name: 'Launch', path: 'D:/App/unins000.exe' },
    { name: '.lnk', path: 'D:/App/uninstall.exe' },
    { name: 'Other', path: 'D:/App/Other.exe', installComponent: true },
    { name: '关于 Runtime', path: 'D:/JRE/control.exe' },
    { name: '关于 Java', path: 'D:/JRE/javacpl.exe', targetProductName: 'Java' },
    { name: 'Microsoft Visual C++ v14 Redistributable (x64)', path: 'D:/Runtime/x64.exe' },
    { name: 'Built-in', path: 'C:/Windows/System32/some.exe' },
    { name: 'System', path: 'uwp:Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy!App' },
    { name: 'Service Manager', path: 'C:/Tools/ServiceManager.exe' },
    { name: 'Team Render Client 2024', path: 'C:/Render/Client.exe' }
  ])('filters auxiliary destinations only from installation view: $name', (app) => {
    expect(isIndependentApplication(app)).toBe(false)
  })

  it('keeps ordinary tools, third-party Store and browser destinations independent', () => {
    for (const app of [
      { name: 'Configuration Designer', path: 'C:/MyApps/Designer.exe' },
      { name: 'Office', path: 'uwp:Microsoft.Office_xyz!Main' },
      { name: 'Browser Dev', path: 'C:/Program Files/Browser/Application/browser.exe' }
    ])
      expect(isIndependentApplication(app)).toBe(true)
    const apps = ['Canvas', 'Notebook'].map((name) => ({
      name,
      path: name + '.lnk',
      targetPath: 'D:/Browser/chrome_proxy.exe',
      installOwner: 'shared',
      installedAtMs: now
    }))
    expect(recentlyInstalledApps(apps, {}, now)).toHaveLength(2)
  })

  it('shows a suite once while leaving separate registrations untouched', () => {
    const group = [
      { ...fresh, path: 'D:/Suite/Canvas.exe', installedAtMs: now },
      { ...editor, installedAtMs: now }
    ]
    const other = { ...fresh, installedAtMs: now }
    const apps = [...group, other]
    attachInstallMetadata(apps, [
      { id: 'A', name: 'Editor', root: 'D:/Suite' },
      { id: 'B', name: 'Canvas', root: 'D:/Canvas' }
    ])
    expect(recentlyInstalledApps(apps, {}, now).map((a) => a.path)).toEqual([
      editor.path,
      other.path
    ])
    expect(apps).toHaveLength(3)
  })

  it('keeps secondary suite commands off the first paint even when a legacy cache has no owner metadata', () => {
    const helper = { name: 'Recognize a track', path: 'D:/Suite/Recognize.exe' }
    const before = [helper, editor]
    const enriched = before.map((app) => ({
      ...app,
      installOwner: 'suite-owner',
      installOwnerName: 'Editor'
    }))
    const history = advanceInstallHistory(empty, enriched, { now })
    const first = applyInstallHistory(before, history)
    expect(first.length).toBe(2)
    expect(recentlyInstalledApps(first, {}, now).map((a) => a.name)).toEqual(['Editor'])
    expect(
      recentlyInstalledApps(applyInstallHistory(enriched, history), {}, now).map((a) => a.name)
    ).toEqual(['Editor'])
    expect(JSON.stringify(history)).not.toContain('suite-owner')
    const separate = { ...helper, installOwner: 'independent', installOwnerName: helper.name }
    const current = advanceInstallHistory(history, [separate, enriched[1]], { now: now + minute })
    expect(
      recentlyInstalledApps(applyInstallHistory([separate, enriched[1]], current), {}, now + minute)
    ).toHaveLength(2)
  })

  it('assigns a unique installer-cache registration to its GUI but not to same-named duplicates or different vendors', () => {
    const app = { name: 'Ocean', path: 'D:/Tools/Ocean/OceanUI.exe', targetPublisher: 'Vendor' }
    const data = {
      id: 'Ocean-id',
      root: 'C:/ProgramData/Package Cache/123',
      name: 'Ocean',
      publisher: 'Vendor',
      installDate: '20241004'
    }
    const apps: ApplicationIdentity[] = [{ ...app }]
    attachInstallMetadata(apps, [data])
    expect(apps[0].installedAtMs).toBe(new Date(2024, 9, 4).getTime())
    const variants: ApplicationIdentity[] = [
      { ...app },
      { ...app, path: 'E:/Tools/Ocean/OceanUI.exe' }
    ]
    attachInstallMetadata(variants, [data])
    expect(variants.every((v) => !v.installOwner)).toBe(true)
    const foreign: ApplicationIdentity[] = [{ ...app }]
    attachInstallMetadata(foreign, [{ ...data, publisher: 'Other' }])
    expect(foreign[0].installOwner).toBeUndefined()
  })

  it('never inherits a host registration; separately registered nested apps survive a hidden parent', () => {
    const apps: ApplicationIdentity[] = [
      { name: 'Board', path: 'C:/A.lnk', targetPath: 'D:/Tools/Browser/chrome_proxy.exe' },
      { name: 'Helper', path: 'D:/Components/Helper.exe' },
      { name: 'Own', path: 'D:/Components/Own/Own.exe' }
    ]
    attachInstallMetadata(
      apps,
      [
        { id: 'b', name: 'Browser', root: 'D:/Tools/Browser', installDate: '20241004' },
        { id: 'p', name: 'Own', root: 'D:/Components/Own' }
      ],
      ['D:/Components']
    )
    expect(apps[0].installedAtMs).toBeUndefined()
    expect(apps[1].installComponent).toBe(true)
    expect(isIndependentApplication(apps[2])).toBe(true)
  })

  it('moves generated versions to hover without changing real names or the source label', () => {
    const app = { ...editor, name: 'Editor 2026', applicationDetail: '版本 1.2 · D:/Build' }
    expect(inlineApplicationDetail(app)).toBeUndefined()
    expect(applicationTooltip(app)).toBe('Editor 2026\n版本 1.2 · D:/Build')
    expect(inlineApplicationDetail({ ...app, applicationDetail: '应用宝' })).toBe('应用宝')
  })
})
