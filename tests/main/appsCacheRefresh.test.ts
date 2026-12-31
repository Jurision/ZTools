import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  advanceInstallHistory,
  INSTALL_HISTORY_KEY
} from '../../src/main/core/commandScanner/installHistory'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const store = new Map<string, unknown>()
  return {
    store,
    launch: vi.fn(),
    scanApplications: vi.fn(),
    getUwpApps: vi.fn(),
    readPackagedWebAppIdentities: vi.fn(),
    getPackageSnapshot: vi.fn(),
    readInstalledRegistrationSnapshot: vi.fn(),
    dbGet: vi.fn((key: string) => store.get(key)),
    dbPut: vi.fn((key: string, value: unknown) => store.set(key, value))
  }
})

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  shell: {}
}))

vi.mock('../../src/main/core/commandLauncher', () => ({ launchApp: mocks.launch }))
vi.mock('../../src/main/core/commandScanner', () => ({
  scanApplications: mocks.scanApplications
}))
vi.mock('../../src/main/core/commandScanner/installedRegistrationSnapshot', () => ({
  readInstalledRegistrationSnapshot: mocks.readInstalledRegistrationSnapshot
}))
vi.mock('../../src/main/core/native', () => ({
  UwpManager: {
    getUwpApps: mocks.getUwpApps,
    getPackageSnapshot: mocks.getPackageSnapshot
  }
}))
vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: mocks.dbGet, dbPut: mocks.dbPut }
}))
vi.mock('../../src/main/core/commandScanner/packagedWebApps', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/core/commandScanner/packagedWebApps')>()),
  readPackagedWebAppIdentities: mocks.readPackagedWebAppIdentities
}))
vi.mock('../../src/main/api/plugin/feature', () => ({ pluginFeatureAPI: {} }))
vi.mock('../../src/main/core/systemSettings/windowsSettings.js', () => ({ WINDOWS_SETTINGS: [] }))
vi.mock('../../src/main/api/renderer/plugins', () => ({ default: {} }))
vi.mock('../../src/main/api/renderer/systemCommands', () => ({ executeSystemCommand: vi.fn() }))
vi.mock('../../src/main/api/renderer/systemSettings', () => ({ systemSettingsAPI: {} }))

import { AppsAPI } from '../../src/main/api/renderer/commands'

describe('AppsAPI 应用缓存刷新', () => {
  it('hides a removed provider package before a pending full scan, rejects stale clicks and keeps usage untouched', async () => {
    const path = 'D:/managed/fixture.lnk'
    const app = {
      name: 'Example',
      path,
      sourcePaths: ['C:/Desktop/A.lnk'],
      applicationId: JSON.stringify(['androws', 'engine', 'VBox', 'org.example.first'])
    }
    const keep = {
      ...app,
      path: 'D:/managed/sibling.lnk',
      sourcePaths: [],
      applicationId: JSON.stringify(['androws', 'engine', 'VBox', 'org.example.second'])
    }
    mocks.store.set('cached-commands', [app, keep])
    mocks.store.set('cached-commands-version', 18)
    mocks.store.set('cached-uwp-package-snapshot', [])
    const api = new AppsAPI()
    const invalidate = vi.fn()
    api.setCatalogProvider(vi.fn(), invalidate)
    const available = {
      package_name: 'org.example.second',
      engine_name: 'VBox',
      state: 1003,
      name: 'Example',
      version_name: '1'
    }
    vi.spyOn(api['presenceSources'], 'android').mockResolvedValue([available])
    let finish!: (value: any) => void
    mocks.scanApplications.mockReturnValueOnce(
      new Promise((done) => {
        finish = done
      })
    )
    const slow = api.refreshAppsCache()
    await Promise.resolve()
    expect(await api.checkRemovedApps(['c:/desktop/a.lnk'])).toBe(true)
    expect(invalidate).toHaveBeenCalledOnce()
    expect(await api.getApps()).toEqual([keep])
    expect(mocks.store.get('cached-commands')).toEqual([app, keep])
    await expect(api.launch({ path, type: 'direct', name: 'Example' })).rejects.toThrow('卸载')
    expect(mocks.launch).not.toHaveBeenCalled()
    expect(mocks.store.has('command-history')).toBe(false)
    expect(mocks.store.has('command-usage-stats')).toBe(false)
    finish({ apps: [keep], complete: true, errors: [] })
    await slow
    expect((await api.getApps()).map((x) => x.path)).toEqual([keep.path])
  })
  it('keeps a launchable app and its usage when only its external shortcut disappears', async () => {
    const api = new AppsAPI()
    const path = 'D:/managed/reader.lnk'
    const row = {
      name: 'Reader',
      path,
      sourcePaths: ['C:/Start/Reader.lnk'],
      targetPath: 'D:/reader/Reader.exe'
    }
    mocks.store.set('cached-commands', [row])
    api['presenceSources'].executable = async () => 'present'
    expect(await api.checkRemovedApps(row.sourcePaths)).toBe(false)
    await api.launch({ path, type: 'direct', name: row.name })
    expect(mocks.launch).toHaveBeenCalledWith(path, undefined)
    expect(mocks.store.get('command-history')).toEqual([expect.objectContaining({ path })])
  })
  it('validates the selected app before dispatch even if no deletion notification arrived', async () => {
    const api = new AppsAPI()
    const path = 'D:/Example.exe'
    mocks.store.set('cached-commands', [{ name: 'Example', path }])
    api['presenceSources'].executable = async () => 'missing'
    await expect(api.launch({ path, type: 'direct' })).rejects.toThrow('卸载')
    expect(mocks.launch).not.toHaveBeenCalled()
    expect(mocks.store.has('command-history')).toBe(false)
  })
  it('does not advance the version or overwrite inventory after a refused write', async () => {
    const old = [{ name: 'Old', path: 'X:/Fixture/old.exe' }]
    mocks.store.set('cached-commands', old)
    mocks.store.set('cached-commands-version', 7)
    mocks.scanApplications.mockResolvedValueOnce({ apps: [], complete: true, errors: [] })
    mocks.dbPut.mockImplementation((key, value) =>
      key === 'cached-commands' ? ({ ok: false } as never) : mocks.store.set(key, value)
    )
    try {
      expect(await new AppsAPI().refreshAppsCache()).toBe(false)
      expect(mocks.store.get('cached-commands')).toEqual(old)
      expect(mocks.store.get('cached-commands-version')).toBe(7)
    } finally {
      mocks.dbPut.mockImplementation((key, value) => mocks.store.set(key, value))
    }
  })
  it('persists registration fingerprints only with complete inventories and notices later installs', async () => {
    mocks.store.set('cached-installed-registration-snapshot', 'previous')
    mocks.readInstalledRegistrationSnapshot.mockResolvedValue('current')
    mocks.scanApplications
      .mockResolvedValueOnce({
        apps: [],
        complete: false,
        errors: ['fixture budget'],
        registrationSnapshot: 'current'
      })
      .mockResolvedValueOnce({
        apps: [],
        complete: true,
        errors: [],
        registrationSnapshot: 'current'
      })
    const api = new AppsAPI()
    expect(await api.haveInstalledRegistrationsChanged()).toBe(true)
    await api.refreshAppsCache()
    expect(await api.haveInstalledRegistrationsChanged()).toBe(true)
    await api.refreshAppsCache()
    expect(await api.haveInstalledRegistrationsChanged()).toBe(false)
    mocks.readInstalledRegistrationSnapshot.mockResolvedValue('next-install')
    expect(await api.haveInstalledRegistrationsChanged()).toBe(true)
  })
  it('serializes package refresh behind a full scan and preserves newly installed native apps', async () => {
    const old = [{ name: 'Fixture Cloud', path: 'D:/One/Cloud.exe' }]
    const latest = [
      ...old,
      { name: 'Fixture Cloud', path: 'D:/Two/Cloud.exe' },
      { name: 'Fixture Cloud', path: 'D:/Three/Cloud.exe' }
    ]
    mocks.store.set('cached-commands', old)
    mocks.store.set('cached-commands-version', 18)
    let finish!: (value: any) => void
    mocks.scanApplications.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    const api = new AppsAPI()
    const full = api.refreshAppsCache()
    await Promise.resolve()
    const packages = api.refreshUwpAppsCache()
    await Promise.resolve()
    expect(mocks.getUwpApps).not.toHaveBeenCalled()
    finish({ apps: latest, complete: true, errors: [] })
    await Promise.all([full, packages])
    expect(mocks.store.get('cached-commands')).toEqual([
      old[0],
      ...latest.slice(1).map((item) => ({ ...item, installedAtMs: expect.any(Number) }))
    ])
  })
  it('reports incomplete refreshes for automatic retry and recovers on the next complete scan', async () => {
    mocks.store.set('cached-commands', [{ name: 'Old', path: 'C:/Old.exe' }])
    mocks.scanApplications
      .mockResolvedValueOnce({ apps: [], complete: false, errors: ['fixture budget'] })
      .mockResolvedValueOnce({
        apps: [{ name: 'New', path: 'C:/New.exe' }],
        complete: true,
        errors: []
      })
    const api = new AppsAPI()
    expect(await api.refreshAppsCache()).toBe(false)
    expect(await api.refreshAppsCache()).toBe(true)
    expect(mocks.store.get('cached-commands')).toEqual([{ name: 'New', path: 'C:/New.exe' }])
  })
  beforeEach(() => {
    mocks.store.clear()
    vi.clearAllMocks()
    mocks.getUwpApps.mockReturnValue([])
    mocks.getPackageSnapshot.mockReturnValue([])
    mocks.readPackagedWebAppIdentities.mockResolvedValue([])
  })

  it('serves only the current release from an older cache while the inventory refresh is pending', async () => {
    const old = {
      name: 'Writer',
      path: 'C:/private/' + 'a'.repeat(64) + '.lnk',
      targetPath: 'D:/Writer/releases/20261217-010101/win-unpacked/Writer.exe',
      targetProductName: 'Writer',
      targetPublisher: 'Publisher',
      launchSignature: 'default',
      installedAtMs: 1
    }
    const active = {
      ...old,
      path: 'C:/private/' + 'b'.repeat(64) + '.lnk',
      sourcePaths: ['C:/Start/Writer.lnk'],
      targetPath: old.targetPath.replace('010101', '020202'),
      installedAtMs: 2
    }
    mocks.store.set('cached-commands', [old, active])
    mocks.store.set('cached-commands-version', 18)
    mocks.store.set('cached-uwp-package-snapshot', [])
    const api = new AppsAPI() as unknown as { getApps: () => Promise<unknown[]> }
    expect(await api.getApps()).toEqual([
      { ...active, installedAtMs: 1, previousLaunchPaths: [old.path] }
    ])
    expect(mocks.scanApplications).not.toHaveBeenCalled()
  })

  it('serves existing version 18 apps before background refresh fills dates', async () => {
    const apps = [{ name: 'Editor', path: 'C:/Editor.exe' }]
    mocks.store.set('cached-commands', apps)
    mocks.store.set('cached-commands-version', 18)
    mocks.store.set('cached-uwp-package-snapshot', [])
    const api = new AppsAPI() as unknown as { getApps: () => Promise<unknown[]> }
    expect(await api.getApps()).toEqual(apps)
    expect(mocks.scanApplications).not.toHaveBeenCalled()
  })

  it('shares one cold scan across concurrent consumers', async () => {
    mocks.scanApplications.mockResolvedValue({ apps: [], complete: true, errors: [] })
    const api = new AppsAPI()
    await Promise.all([api.getApps(), api.getApps(), api.getApps()])
    expect(mocks.scanApplications).toHaveBeenCalledTimes(1)
  })

  it('rebuilds a stale version 17 cache once on upgrade', async () => {
    mocks.store.set('cached-commands', [{ name: 'Old App', path: 'C:/Fixture/old.exe' }])
    mocks.store.set('cached-commands-version', 17)
    mocks.store.set('cached-uwp-package-snapshot', [])
    const discovered = [{ name: '百度网盘', path: 'D:/Fixture/BaiduNetdisk.exe' }]
    mocks.scanApplications.mockResolvedValue({ apps: discovered, complete: true, errors: [] })
    const api = new AppsAPI() as unknown as { getApps: () => Promise<unknown[]> }
    expect(await api.getApps()).toEqual(discovered)
    expect(mocks.store.get('cached-commands-version')).toBe(18)
    expect(await api.getApps()).toEqual(discovered)
    expect(mocks.scanApplications).toHaveBeenCalledTimes(1)
  })

  it('keeps the old cache version after failed repair so the next request can retry', async () => {
    const oldApps = [{ name: 'Old App', path: 'C:/Fixture/old.exe' }]
    mocks.store.set('cached-commands', oldApps)
    mocks.store.set('cached-commands-version', 17)
    mocks.store.set('cached-uwp-package-snapshot', [])
    mocks.scanApplications.mockResolvedValue({
      apps: [],
      complete: false,
      errors: ['fixture timeout']
    })
    const api = new AppsAPI() as unknown as { getApps: () => Promise<unknown[]> }
    expect(await api.getApps()).toEqual(oldApps)
    expect(mocks.store.get('cached-commands-version')).toBe(17)
    expect(mocks.dbPut).not.toHaveBeenCalled()
  })

  it('merges packaged aliases on initial scanning and subsequent package refresh', async () => {
    const entries = ['store', 'browser', 'dev'].map((id) => ({
      name: 'Website',
      appId: `${id}!App`,
      icon: 'C:/Fixture/icon.png'
    }))
    mocks.getUwpApps.mockReturnValue(entries)
    mocks.readPackagedWebAppIdentities.mockResolvedValue(
      entries.map((entry, index) => ({
        appId: entry.appId,
        identity: index === 2 ? 'b'.repeat(64) : 'a'.repeat(64),
        store: index === 0
      }))
    )
    mocks.scanApplications.mockResolvedValue({ apps: [], complete: true, errors: [] })
    const api = new AppsAPI() as AppsAPI & { getApps: () => Promise<any[]> }
    const apps = await (api as any).getApps()
    expect(apps.map((x: any) => x.path)).toEqual(['uwp:store!App', 'uwp:dev!App'])
    await api.refreshUwpAppsCache()
    expect((mocks.store.get('cached-commands') as any[]).map((x) => x.path)).toEqual([
      'uwp:store!App',
      'uwp:dev!App'
    ])
    expect(mocks.readPackagedWebAppIdentities).toHaveBeenCalledTimes(2)
  })

  it('publishes a newly found shortcut during a partial scan, keeps old entries and removes them only after a complete retry', async () => {
    const oldApps = [{ name: 'Old App', path: 'C:\\OldApp.lnk' }]
    mocks.store.set('cached-commands', oldApps)
    mocks.store.set('cached-commands-version', 18)
    mocks.scanApplications.mockResolvedValue({
      apps: [{ name: 'Partial App', path: 'C:\\PartialApp.lnk' }],
      complete: false,
      errors: ['flat:C:\\Desktop: scan timed out']
    })
    const api = new AppsAPI()
    const notify = vi.spyOn(api, 'invalidateCommandsCache')
    const fresh = { name: 'Partial App', path: 'C:/PartialApp.lnk' }
    const expected = [
      ...oldApps,
      { ...fresh, installedAtMs: expect.any(Number), path: String.raw`C:\PartialApp.lnk` }
    ]
    expect(await api.refreshAppsCache()).toBe(false)
    expect(mocks.store.get('cached-commands')).toEqual(expected)
    expect(notify).toHaveBeenCalledWith(true)
    // A retry must not create duplicate rows or repeatedly reload the renderer.
    mocks.scanApplications.mockResolvedValueOnce({
      apps: [fresh],
      complete: false,
      errors: ['timeout']
    })
    expect(await api.refreshAppsCache()).toBe(false)
    expect(notify).toHaveBeenCalledTimes(1)
    mocks.scanApplications.mockResolvedValueOnce({ apps: [fresh], complete: true, errors: [] })
    expect(await api.refreshAppsCache()).toBe(true)
    expect(mocks.store.get('cached-commands')).toEqual([
      { ...fresh, installedAtMs: expect.any(Number) }
    ])
  })

  it('keeps distinct installations and adds Store entries during a partial native scan', async () => {
    const old = { name: 'Editor', path: 'C:/Private/a.lnk', sourcePaths: ['C:/Menu/a.lnk'] }
    const second = { name: 'Editor', path: 'D:/Other/Editor.exe' }
    mocks.store.set('cached-commands', [old])
    mocks.store.set('cached-installed-registration-snapshot', 'prior')
    mocks.scanApplications.mockResolvedValue({
      apps: [{ name: 'Editor', path: 'C:/Menu/a.lnk' }, second],
      complete: false,
      errors: ['denied']
    })
    mocks.getUwpApps.mockReturnValue([{ name: 'Store', appId: 'Store!App', icon: '' }])
    const api = new AppsAPI()
    expect(await api.refreshAppsCache()).toBe(false)
    expect((mocks.store.get('cached-commands') as { path: string }[]).map((x) => x.path)).toEqual([
      old.path,
      second.path,
      'uwp:Store!App'
    ])
    expect(await new AppsAPI().haveInstalledRegistrationsChanged()).toBe(true)
  })

  it('首次扫描不完整时也缓存可用结果但不标记完整', async () => {
    mocks.scanApplications.mockResolvedValue({
      apps: [{ name: 'Partial App', path: 'C:\\PartialApp.lnk' }],
      complete: false,
      errors: ['recursive:C:\\Start Menu: runner exited']
    })
    mocks.getUwpApps.mockReturnValue([
      { name: 'Store App', appId: 'Publisher.StoreApp', icon: 'C:\\StoreApp.png' }
    ])
    const api = new AppsAPI() as unknown as {
      scanAndCacheApps: () => Promise<{ apps: Array<{ path: string }>; cacheUpdated: boolean }>
    }

    const result = await api.scanAndCacheApps()

    expect(result.cacheUpdated).toBe(true)
    expect(result.apps.map((app) => app.path)).toEqual([
      'C:\\PartialApp.lnk',
      'uwp:Publisher.StoreApp'
    ])
    expect(mocks.store.get('cached-commands')).toEqual(result.apps)
    expect(mocks.store.has('cached-commands-version')).toBe(false)
  })

  it('backfills dates on partial upgrades without losing launch metadata or dating unrelated old apps', async () => {
    const app = { name: 'Editor', path: 'C:/Editor.exe' }
    mocks.store.set('cached-commands', [{ ...app, icon: 'saved' }])
    mocks.store.set('cached-commands-version', 17)
    const other = { name: 'Other', path: 'C:/Other.exe' }
    mocks.scanApplications.mockResolvedValue({
      apps: [{ ...app, installedAtMs: 500 }, other],
      complete: false,
      errors: ['partial']
    })
    const api = new AppsAPI()
    await api.refreshAppsCache()
    expect(mocks.store.get('cached-commands')).toEqual([
      { ...app, icon: 'saved', installedAtMs: 500 },
      other
    ])
  })

  it('publishes native installs and retries when Store enumeration fails', async () => {
    const storeApp = { name: 'Store app', path: 'uwp:fixture!App' }
    const native = { name: 'Native', path: 'C:/New.exe' }
    mocks.store.set('cached-commands', [storeApp])
    mocks.scanApplications.mockResolvedValue({
      apps: [native],
      complete: true,
      errors: [],
      registrationSnapshot: 'current'
    })
    mocks.getUwpApps.mockImplementationOnce(() => {
      throw Error('store offline')
    })
    const api = new AppsAPI()
    expect(await api.refreshAppsCache()).toBe(false)
    expect(mocks.store.get('cached-commands')).toEqual([native, storeApp])
    expect(await api.haveInstalledRegistrationsChanged()).toBe(true)
    expect(await api.refreshAppsCache()).toBe(true)
    expect(mocks.store.get('cached-commands')).toEqual([native])
  })
  it('独立 UWP 刷新保留 Win32 条目且不调用快捷方式扫描器', async () => {
    mocks.store.set('cached-commands-version', 18)
    mocks.store.set('cached-commands', [
      { name: 'Win32 App', path: 'C:\\Win32App.lnk' },
      { name: 'Old Store App', path: 'uwp:Publisher.OldStoreApp' }
    ])
    mocks.getUwpApps.mockReturnValue([
      { name: 'New Store App', appId: 'Publisher.NewStoreApp', icon: 'C:\\NewStoreApp.png' }
    ])
    mocks.getPackageSnapshot.mockReturnValue(['Publisher.NewStoreApp_2.0.0.0_x64'])
    const api = new AppsAPI()

    await api.refreshUwpAppsCache()

    expect(mocks.scanApplications).not.toHaveBeenCalled()
    expect(mocks.store.get('cached-commands')).toEqual([
      { name: 'Win32 App', path: 'C:\\Win32App.lnk' },
      {
        name: 'New Store App',
        installedAtMs: expect.any(Number),
        path: 'uwp:Publisher.NewStoreApp',
        icon: expect.stringContaining('ztools-icon://')
      }
    ])
    expect(mocks.store.get('cached-uwp-package-snapshot')).toEqual([
      'Publisher.NewStoreApp_2.0.0.0_x64'
    ])
  })
})

describe('device installation journal integration', () => {
  it('consumes one validated migration after saving and ignores a later seed when a ledger exists', async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), 'ztools-events-'))
    const file = path.join(temp, 'install-history-seed-v1.json')
    const fixture = { name: 'Paper', path: 'D:/Paper.exe', targetVersion: '3.0' }
    const now = Date.now()
    const seed = advanceInstallHistory(
      advanceInstallHistory(undefined, [], { now: now - 10000 }),
      [fixture],
      { now: now - 5000 }
    )
    mocks.store.clear()
    mocks.readPackagedWebAppIdentities.mockResolvedValue([])
    mocks.getPackageSnapshot.mockReturnValue([])
    mocks.getUwpApps.mockReturnValue([])
    vi.stubEnv('ZTOOLS_DATA_ROOT', temp)
    try {
      await writeFile(file, JSON.stringify(seed))
      mocks.scanApplications.mockResolvedValueOnce({ apps: [fixture], complete: true, errors: [] })
      const api = new AppsAPI()
      expect(await api.refreshAppsCache()).toBe(true)
      expect(mocks.store.get(INSTALL_HISTORY_KEY)).toMatchObject({
        records: [{ detected: now - 5000 }]
      })
      await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
      const newer = advanceInstallHistory(seed, [{ ...fixture, targetVersion: '4.0' }], { now })
      await writeFile(file, JSON.stringify(newer))
      const reopened = new AppsAPI() as unknown as { appsWithHistory(): Promise<any[]> }
      expect((await reopened.appsWithHistory())[0].installActivity).toMatchObject({
        detected: now - 5000,
        version: '3.0'
      })
      expect(await readFile(file, 'utf8')).toEqual(JSON.stringify(newer))
    } finally {
      vi.unstubAllEnvs()
      await rm(temp, { force: true, recursive: true })
    }
  })

  it('only records verified changes, survives a new API instance, never promotes a partial scan', async () => {
    mocks.store.clear()
    mocks.getUwpApps.mockReturnValue([])
    mocks.getPackageSnapshot.mockReturnValue([])
    mocks.readPackagedWebAppIdentities.mockResolvedValue([])
    const previous = { name: 'Ink', path: 'D:/Ink.exe', targetVersion: '1.0' }
    const next = { ...previous, targetVersion: '2.0' }
    const fresh = { name: 'Paint', path: 'D:/Paint.exe' }
    const key = 'application-install-history-v1'
    mocks.scanApplications.mockResolvedValueOnce({ apps: [previous], complete: true, errors: [] })
    const api = new AppsAPI()
    expect(await api.refreshAppsCache()).toBe(true)
    const first = mocks.store.get(key)
    expect(first).toMatchObject({ format: 1, records: [{ version: '1.0' }] })
    mocks.scanApplications.mockResolvedValueOnce({
      apps: [fresh],
      complete: false,
      errors: ['test']
    })
    expect(await api.refreshAppsCache()).toBe(false)
    expect(mocks.store.get(key)).toEqual(first)
    mocks.scanApplications.mockResolvedValueOnce({
      apps: [next, fresh],
      complete: true,
      errors: []
    })
    expect(await api.refreshAppsCache()).toBe(true)
    const reopened = new AppsAPI() as unknown as { appsWithHistory(): Promise<any[]> }
    expect(await reopened.appsWithHistory()).toMatchObject([
      {
        name: 'Ink',
        installActivity: { from: '1.0', version: '2.0', updated: expect.any(Number) }
      },
      { name: 'Paint', installActivity: { detected: expect.any(Number) } }
    ])
  })
})
