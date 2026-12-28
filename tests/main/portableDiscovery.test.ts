import { describe, it, expect, vi } from 'vitest'
vi.mock('../../src/main/core/native/index', () => ({
  MuiResolver: { resolve: vi.fn(() => new Map()) }
}))
import { stat, rename, unlink, copyFile } from 'node:fs/promises'
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  manualExecutable,
  repairMoves,
  sweepKey,
  selectApps,
  indexedCandidates,
  indexSource,
  previousPresence,
  settings,
  key,
  reconcile,
  type Entry,
  type Options,
  type Inventory
} from '../../src/main/core/commandScanner/portableSelection'
import {
  changedGroup,
  moveProof,
  PortableDiscovery
} from '../../src/main/core/commandScanner/portableDiscovery'
import {
  advanceInstallHistory,
  applyInstallHistory
} from '../../src/main/core/commandScanner/installHistory'
import { shouldSkipShortcut } from '../../src/main/core/commandScanner/windowsScanner'
import type { Command } from '../../src/main/core/commandScanner/types'

const root = 'D:\\Apps'
const opts = settings(null, [root])
/**
 * Create a synthetic, independently named product without a Windows registration.
 * @param name Product label.
 * @param extra Overrides for launcher and version cases.
 * @returns Fixture metadata.
 */
function entry(name: string, extra: Partial<Entry> = {}): Entry {
  return {
    root,
    group: name,
    path: root + '\\' + name + '\\' + name + '.exe',
    product: name,
    version: '1.0',
    company: 'Example',
    machine: 34404,
    description: '',
    target: '',
    gui: true,
    born: '',
    ...extra
  }
}
/**
 * Apply the real ranking pipeline to fixture paths only.
 * @param rows New files.
 * @param options Directory and review controls.
 * @param existing Previously resolved registrations.
 * @param prior Previous complete inventory.
 * @param baseline Initial directory scan.
 * @returns Publication and review list.
 */
function collect(
  rows: Entry[],
  options: Options = opts,
  existing: Command[] = [],
  prior: Command[] = [],
  baseline = false
) {
  const data: Inventory = { rows, roots: [root], store: [], issues: [], checked: 1 }
  return selectApps(existing, data, options, prior, (x) => x, baseline ? [key(root)] : [])
}
describe('directory discovery', () => {
  it('coalesces timeout recovery and never revives stopped or superseded watchers', async () => {
    vi.useFakeTimers()
    const watcher = new PortableDiscovery()
    const scan = vi.fn(async () => {})
    watcher['active'] = true
    watcher['scan'] = scan
    try {
      watcher['retryTimeout'](0)
      watcher['retryTimeout'](0)
      await vi.advanceTimersByTimeAsync(29999)
      expect(scan).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(scan).toHaveBeenCalledTimes(1)
      expect(scan).toHaveBeenCalledWith(undefined, false, false, true)
      watcher['retryTimeout'](0)
      watcher['cancelTimeoutRetry']()
      watcher['retryTimeout'](-1)
      await vi.advanceTimersByTimeAsync(31000)
      watcher['retryTimeout'](0)
      watcher.stop()
      await vi.advanceTimersByTimeAsync(31000)
      expect(scan).toHaveBeenCalledTimes(1)
    } finally {
      watcher.stop()
      vi.useRealTimers()
    }
  })
  it('detects whole subfolder moves without watching ordinary file writes', () => {
    expect(changedGroup('rename', 'Bundle\\Example-2.3')).toBe('bundle')
    expect(changedGroup('rename', 'Bundle\\Editor')).toBe('bundle')
    expect(changedGroup('rename', 'Suite\\Editor\\bin')).toBe('suite')
    expect(changedGroup('rename', 'Suite\\cache\\bin')).toBe('')
    expect(changedGroup('rename', 'Suite\\report.pdf')).toBe('')
    expect(changedGroup('change', 'Suite\\Editor')).toBe('')
  })
  it('recognizes standalone unbranded GUI releases only with corroborating folder evidence', () => {
    const app = entry('Viewer DLNA', {
      product: '',
      path: root + '\\Viewer DLNA\\Viewer-Windows-v1.2.exe'
    })
    const tool = entry('Collection', {
      product: '',
      path: root + '\\Collection\\电子书ABC转换\\Abc2Pdf.exe',
      pairedIni: true
    })
    expect(
      collect([app, tool])
        .added.map((x) => x.name)
        .sort()
    ).toEqual(['Abc2Pdf', 'Viewer'])
    for (const row of [
      { ...app, gui: false },
      { ...tool, pairedIni: false },
      { ...tool, path: root + '\\Collection\\Unknown\\Abc2Pdf.exe' },
      { ...tool, external: true }
    ])
      expect(collect([row]).added).toHaveLength(0)
  })
  it('supplements deep GUIs, isolates external paths, and suppresses tools and registered duplicates', () => {
    const files = indexedCandidates(
      [
        'D:\\Apps\\Suite\\old\\deep\\Demo\\Demo.exe',
        'E:\\Other\\Alpha\\Alpha.exe',
        'D:\\Downloads\\Bad\\Bad.exe',
        'D:\\Apps\\Setup\\Setup.exe',
        'D:\\Apps\\Suite\\old\\deep\\Demo\\Demo.exe'
      ].map((f) => ({ name: path.win32.basename(f), dir: path.win32.dirname(f) })),
      [root],
      []
    )
    expect(files.map((f) => f.external)).toEqual([false, true])
    const entries = files.map((f) =>
      entry(path.win32.parse(f.path).name, {
        ...f,
        root: indexSource,
        company: f.external ? '' : 'Example'
      })
    )
    const { added, pending } = collect(entries)
    expect(added.map((a) => a.name)).toEqual(['Demo'])
    expect(pending[0].name).toBe('Alpha')
    expect(collect(entries, opts, added).added).toHaveLength(0)
  })
  it('uses an agreeing folder and filename while retaining the product alias', () => {
    const [app] = collect([entry('Orbit', { product: 'framework' })]).added
    expect(app.name).toBe('Orbit')
    expect(app.aliases).toContain('framework')
  })
  it('admits corroborated external GUIs but not builds, helpers or ignored entries', () => {
    const a = entry('Compass', {
      root: indexSource,
      external: true,
      path: 'F:\\Suite\\Compass\\Compass.exe'
    })
    expect(collect([a]).added).toHaveLength(1)
    expect(collect([a], { ...opts, ignored: [a.path] }).added).toHaveLength(0)
    for (const x of [
      { ...a, gui: false },
      { ...a, path: 'F:\\build\\Compass\\Compass.exe' },
      { ...a, product: 'unknown' }
    ])
      expect(collect([x]).added).toHaveLength(0)
  })
  it('retains manual selections beyond the old limit without index hits or product metadata', () => {
    const paths = Array.from({ length: 165 }, (_, i) => 'F:\\Custom\\p' + i + '.exe')
    expect(indexedCandidates([], [], paths)).toHaveLength(165)
    const row = entry('p164', {
      path: paths[164],
      root: indexSource,
      external: true,
      product: '',
      gui: false
    })
    expect(collect([row, row], { ...opts, accepted: paths }).added).toHaveLength(1)
    for (const file of [
      '\\\\server\\a.exe',
      'C:\\Windows\\a.exe',
      'F:\\demo\\..\\p.exe',
      'D:\\run.cmd',
      'D:\\a.exe:other.exe'
    ])
      expect(manualExecutable(file)).toBe(false)
  })
  it('separates self-identifying GUI monitors from updaters', () => {
    expect(
      collect([entry('OrbitMonitor'), entry('OrbitUpgrade'), entry('升级工具')]).added.map(
        (x) => x.name
      )
    ).toEqual(['OrbitMonitor'])
  })
  it('keeps independent sibling products through full, indexed and partial scans', () => {
    const registered = {
      name: 'Folder Editor',
      path: 'first.lnk',
      targetPath: root + '\\Collection\\Editor\\Editor.exe'
    }
    const item = entry('Viewer', {
      group: 'Collection',
      path: root + '\\Collection\\Viewer\\Viewer.exe'
    })
    const indexed = { ...item, root: indexSource, group: 'Viewer' }
    const full = collect([item], opts, [registered]).added
    expect(full.map((x) => x.path)).toEqual([item.path])
    expect(collect([indexed], opts, [registered]).added.map((x) => x.path)).toEqual([item.path])
    const dirty = new Map([[key(root), new Set(['other'])]])
    const merged = reconcile([item], [indexed], [root, indexSource], dirty)
    expect(merged).toEqual([item])
    expect(collect(merged, opts, [registered]).added).toEqual(full)
    const removed = reconcile(merged, [], [root], new Map([[key(root), new Set(['collection'])]]))
    expect(removed).toEqual([])
    expect(
      collect([item], { ...opts, ignored: [item.path.toUpperCase()] }, [registered]).added
    ).toEqual([])
    expect(
      collect([item], opts, [
        registered,
        { name: 'Viewer', path: 'new.lnk', targetPath: item.path }
      ]).added
    ).toEqual([])
  })
  it('ranks standalone sibling folders separately without exposing suite internals', () => {
    const v = entry('Viewer', {
      group: 'Collection',
      path: root + '\\Collection\\Viewer\\Viewer.exe',
      machine: 332
    })
    const e = entry('Editor', {
      group: 'Collection',
      path: root + '\\Collection\\Editor\\Editor.exe'
    })
    const old = {
      name: 'Existing',
      path: 'existing.lnk',
      targetPath: root + '\\Collection\\Existing\\bin\\App.exe'
    }
    expect(
      collect([v, e])
        .added.map((x) => x.name)
        .sort()
    ).toEqual(['Editor', 'Viewer'])
    const bin = { ...e, path: root + '\\Collection\\Editor\\bin\\Editor.exe' }
    expect(
      collect([bin, v], opts, [old])
        .added.map((x) => x.name)
        .sort()
    ).toEqual(['Editor', 'Viewer'])
    const helpers = [
      { ...v, product: 'Editor' },
      { ...v, gui: false },
      { ...v, path: root + '\\Collection\\Existing\\Viewer.exe' },
      entry('Checker', { group: 'Collection', path: root + '\\Collection\\Checker\\Checker.exe' }),
      entry('ViewerHelper', {
        group: 'Collection',
        path: root + '\\Collection\\ViewerHelper\\ViewerHelper.exe'
      })
    ]
    expect(collect(helpers, opts, [old]).added).toEqual([])
    expect(
      collect([v], opts, [{ ...old, targetPath: root + '\\Collection\\Main.exe' }]).added
    ).toEqual([])
    const x86 = { ...v, path: v.path.replace('.exe', 'X86.exe'), machine: 332 }
    const x64 = { ...v, machine: 34404 }
    expect(collect([x86], opts, [old]).added.map((a) => a.path)).toEqual([x86.path])
    expect(collect([x86, x64], opts, [old]).added.map((a) => a.path)).toEqual([x64.path])
    expect(collect([x64, x86], opts, [old]).added.map((a) => a.path)).toEqual([x64.path])
    expect(
      collect([{ ...v, root: indexSource, group: 'Viewer' }], opts, [
        { ...old, targetPath: root + '\\Collection\\Main.exe' }
      ]).added
    ).toEqual([])
  })
  it('does not promote nested components or inner portable implementations, but allows explicit imports', () => {
    for (const folder of ['components', 'App', 'Source', 'runtime']) {
      const component = entry('Orbit', {
        root: indexSource,
        path: root + '\\Collection\\' + folder + '\\Orbit\\Orbit.exe'
      })
      expect(collect([component]).added).toHaveLength(0)
      expect(collect([component], { ...opts, accepted: [component.path] }).added).toHaveLength(1)
    }
  })
  it('retains independent index-only products below the directory walk depth', () => {
    const registered = {
      name: 'Editor',
      path: 'Editor.lnk',
      targetPath: root + '\\Suite\\Editor.exe'
    }
    const deep = entry('Viewer', {
      root: indexSource,
      path: root + '\\Suite\\Version\\Viewers\\Viewer\\Viewer.exe'
    })
    const sibling = entry('Reader', {
      root: indexSource,
      path: root + '\\Suite\\Other\\Reader\\Reader.exe'
    })
    expect(
      collect([deep, sibling], opts, [registered])
        .added.map((x) => x.name)
        .sort()
    ).toEqual(['Reader', 'Viewer'])
  })
  it('repairs a false reinstall carried forward by an earlier scanner without changing proven dates', () => {
    const now = Date.now()
    const [item] = collect([
      entry('Legacy', { born: new Date(now - 86400000).toISOString() })
    ]).added
    const previous = advanceInstallHistory(undefined, [item], { now: now - 600000 })
    const missing = advanceInstallHistory(previous, [], { now: now - 450000 })
    const removed = advanceInstallHistory(missing, [], { now: now - 180000 })
    const observed = advanceInstallHistory(removed, [{ ...item, portableStamp: '' }], {
      now: now - 60000
    })
    expect(observed.records[0].reinstalled).toBe(true)
    const corrected = advanceInstallHistory(observed, [item], { now })
    expect(corrected.records[0].detected).toBeUndefined()
    expect(corrected.records[0].reinstalled).toBeUndefined()
    const proven = { ...observed, records: [{ ...observed.records[0], estimated: now - 120000 }] }
    expect(advanceInstallHistory(proven, [item], { now }).records[0].estimated).toBe(now - 120000)
  })
  it('does not date a rediscovered portable executable as a fresh install', () => {
    const now = Date.now()
    const item = entry('Legacy', {
      group: 'Collection',
      path: root + '\\Collection\\Legacy\\Legacy.exe',
      born: new Date(now - 86400000).toISOString()
    })
    const apps = collect([item]).added
    const prior = advanceInstallHistory(undefined, [], { now: now - 60000 })
    const detected = (items: Command[]) =>
      applyInstallHistory(items, advanceInstallHistory(prior, items, { now }))[0].installActivity
        .detected
    expect(detected(apps)).toBeUndefined()
    expect(detected(collect([{ ...item, born: new Date(now - 10000).toISOString() }]).added)).toBe(
      now
    )
  })
  it('normalizes local subdirectories and refuses volumes, UNC and relative paths', () => {
    expect(
      settings(
        {
          roots: [
            root,
            root + '\\',
            'C:\\',
            '\\\\server\\share',
            'X:\\folder\\..',
            '..',
            'C:\\Windows'
          ]
        },
        []
      ).roots
    ).toEqual([root])
    expect(collect([entry('Novel')], { ...opts, enabled: false }).added).toEqual([])
  })
  it('prefers a native main binary over an alternate launcher or other architecture', () => {
    const item = entry('Nebula')
    const variants = ['Launcher', 'x86', 'ARM64'].map((s, i) =>
      entry('Nebula', {
        path: item.path.replace('.exe', s + '.exe'),
        machine: [34404, 332, 43620][i]
      })
    )
    expect(collect([...variants, item]).added.map((x) => x.path)).toEqual([item.path])
    expect(collect([{ ...item, gui: false }, variants[0]]).added[0].path).toBe(item.path)
  })
  it('does not publish registered routes twice or leak helper programs', () => {
    const item = entry('ExampleEditor')
    expect(
      collect([item], opts, [
        { name: '编辑器', path: 'link.lnk', targetPath: item.path.toUpperCase() }
      ]).added
    ).toEqual([])
    expect(
      collect([entry('SampleAgent'), entry('EditorUpdater'), entry('Game', { gui: false })]).added
    ).toEqual([])
  })
  it('keeps launchers reviewable with explicit allow, disable and ignore controls', () => {
    const file = entry('Demo', { path: root + '\\Demo\\DemoRun.bat', gui: false })
    expect(collect([file]).pending).toHaveLength(1)
    expect(collect([file], { ...opts, ignored: [file.path] }).pending).toHaveLength(0)
    expect(collect([file], { ...opts, accepted: [file.path] }).added[0].path).toBe(file.path)
    expect(collect([file], { ...opts, launchers: false }).pending).toHaveLength(0)
  })
  it('tracks additions and removals only for the notified bucket and retains failed reads', () => {
    const a = entry('Alpha'),
      b = entry('Beta'),
      c = entry('Gamma')
    const dirty = new Map([[key(root), new Set(['alpha', 'gamma'])]])
    expect(reconcile([a, b], [], [], dirty)).toEqual([a, b])
    expect(reconcile([a, b], [c], [root], dirty)).toEqual([b, c])
    expect(changedGroup('change', 'Beta\\bin\\Beta.exe')).toBe('beta')
    expect(changedGroup('change', 'Beta\\cache\\update.exe')).toBe('')
    expect(changedGroup('change', 'Beta\\log.txt')).toBe('')
    expect(changedGroup('rename', 'Alpha')).toBe('alpha')
  })
  it('preserves independent products when the executable shares a name with a filtered term', () => {
    expect(shouldSkipShortcut('Example Website Copier', 'F:\\Demo\\Example.exe')).toBe(false)
    expect(shouldSkipShortcut('Uninstall Wizard', 'C:\\Programs\\UninstallWizard.exe')).toBe(false)
    expect(shouldSkipShortcut('Uninstall Example', 'F:\\Demo\\uninstall.exe')).toBe(true)
    expect(shouldSkipShortcut('Example Website', 'F:\\Demo\\Example.exe')).toBe(true)
  })
  it('backfills without promotion, records a new app and separates version changes and moves', () => {
    const a = entry('First'),
      b = entry('Second')
    const now = Date.now()
    const first = collect([a], opts, [], [], true).added
    const baseline = advanceInstallHistory(
      advanceInstallHistory(undefined, [], { now: now - 1000 }),
      first,
      { now }
    )
    expect(applyInstallHistory(first, baseline)[0].installActivity.detected).toBeUndefined()
    const next = collect([{ ...a, version: '2.0' }, b], opts, [], first).added
    const history = advanceInstallHistory(baseline, next, { now: now + 1000 })
    const activity = applyInstallHistory(next, history)
    expect(activity[0].installActivity.updated).toBe(now + 1000)
    expect(activity[1].installActivity.detected).toBe(now + 1000)
    const moved = collect(
      [{ ...b, group: 'Moved', path: root + '\\Moved\\Second.exe' }],
      opts,
      [],
      next
    ).added
    expect(moved[0].previousLaunchPaths).toEqual([b.path])
  })
  it('adds only unrepresented package routes and respects a machine baseline', () => {
    const data = {
      rows: [],
      issues: [],
      checked: 1,
      roots: [],
      store: [{ name: 'Package', path: 'uwp:family!app', icon: 'icon.png', version: '2' }]
    }
    const apps = selectApps([], data, opts, [], (x) => x, ['store']).added
    expect(apps[0].unknownOriginalDate).toBe(true)
    expect(selectApps(apps, data, opts, [], (x) => x, []).added).toEqual([])
  })
  it.runIf(process.platform === 'win32')(
    'enumerates only selected temporary folders and never executes a script',
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'ztools-scan-'))
      try {
        const group = '测试 工具'
        mkdirSync(path.join(dir, group))
        copyFileSync(process.execPath, path.join(dir, group, 'Example.exe'))
        writeFileSync(path.join(dir, group, 'launch.bat'), '@exit /b 1')
        mkdirSync(path.join(dir, 'node_modules'))
        writeFileSync(path.join(dir, 'node_modules', 'launch.bat'), '@exit /b 1')
        const scan = (groups?: string[]) =>
          JSON.parse(
            execFileSync(
              'powershell.exe',
              [
                '-NoProfile',
                '-NonInteractive',
                '-ExecutionPolicy',
                'Bypass',
                '-File',
                'resources/windows-portable-apps.ps1'
              ],
              {
                input: JSON.stringify({ roots: [{ path: dir, groups }], store: false }),
                windowsHide: true,
                encoding: 'utf8'
              }
            )
          )
        expect(scan().rows).toHaveLength(2)
        expect(scan(['elsewhere']).rows).toEqual([])
        // Removing a real temporary program must evict its result on the next grouped scan.
        rmSync(path.join(dir, group, 'Example.exe'))
        expect(scan([group.toLowerCase()]).rows.map((r: Entry) => path.basename(r.path))).toEqual([
          'launch.bat'
        ])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    20000
  )
})

describe('retroactive discovery and install history', () => {
  it('discards synthetic dates only when both shortcut and target predate the observation window', async () => {
    const now = Date.UTC(2026, 5, 11, 12)
    const day = 86400000
    const row = entry('Aster', { born: new Date(now - 100 * day).toISOString() })
    const link =
      (process.env.SystemDrive || 'C:') +
      '\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Aster.lnk'
    const app = {
      name: 'Aster',
      path: 'C:\\retained.lnk',
      sourcePaths: [link],
      targetPath: row.path,
      installedAtMs: now
    }
    const baseline = advanceInstallHistory(undefined, [], { now: now - day })
    const old = advanceInstallHistory(baseline, [app], { now })
    expect(old.records[0].installed).toBeTruthy()
    const evidence = await previousPresence([app], [row], async () => now - 90 * day)
    const fixed = advanceInstallHistory(old, [app], { now: now + 1000, priorPresence: evidence })
    expect(fixed.records[0].installed).toBeUndefined()
    expect(fixed.records[0].detected).toBeUndefined()
    const newLink = await previousPresence([app], [row], async () => now)
    expect(
      advanceInstallHistory(old, [app], { now, priorPresence: newLink }).records[0].installed
    ).toBeTruthy()
    expect(
      advanceInstallHistory(old, [{ ...app, installOwner: 'vendor' }], {
        now,
        priorPresence: evidence
      }).records[0].installed
    ).toBeTruthy()
    expect(
      (
        await previousPresence([app], [row], async () => {
          throw Error('missing')
        })
      ).size
    ).toBe(0)
    expect(
      (await previousPresence([{ ...app, sourcePaths: [] }], [row], async () => now - day)).size
    ).toBe(0)
  })
})

it('keeps searchable names and approved artwork through a verified move across refreshes', async () => {
  const from = entry('Novel'),
    to = { ...from, path: root + '\\new\\Novel.exe' }
  const icon = 'data:image/png;base64,iVBORw0KGgoAAA=='
  const config = settings(
    { ...opts, accepted: [from.path], appearance: { [from.path]: { name: '阅读', icon } } },
    []
  )
  await repairMoves(config, [from], async () => 'volume:123')
  await repairMoves(config, [], async () => '')
  await repairMoves(config, [to], async (p) => (p === to.path ? 'volume:123' : ''))
  const result = collect([to], settings(config, [])).added[0]
  expect(result).toMatchObject({ name: '阅读', icon, previousLaunchPaths: [from.path] })
  expect(result.aliases).toContain('Novel')
})
it('rejects external icon URLs, copied files and inaccessible originals', async () => {
  const from = entry('Novel'),
    to = { ...from, path: root + '\\new\\Novel.exe' }
  const config = settings(
    { ...opts, accepted: [from.path], appearance: { [from.path]: { icon: 'https://invalid' } } },
    []
  )
  expect(config.appearance).toEqual({})
  await repairMoves(config, [from], async () => '1')
  await repairMoves(config, [to], async (p) => (p === to.path ? '2' : ''))
  await repairMoves(config, [to], async (p) => (p === to.path ? '1' : null))
  expect(config.accepted).toEqual([from.path])
})
it('ignores index reorder but notices new paths', () => {
  const a = entry('Map'),
    b = entry('Times')
  expect(sweepKey([a, b])).toBe(sweepKey([b, a]))
  expect(sweepKey([a, b])).not.toBe(sweepKey([b]))
})

it('promotes a standalone branded GUI when all three names differ but not ambiguous siblings', () => {
  const one = entry('Bundle', { path: root + '\\Bundle\\hxcore.exe', product: 'Northern Light' })
  expect(collect([one]).added.map((a) => a.name)).toEqual(['Northern Light'])
  expect(collect([{ ...one, company: '' }]).added).toHaveLength(0)
  expect(
    collect([one, { ...one, path: root + '\\Bundle\\other.exe', product: 'Something else' }]).added
  ).toHaveLength(0)
})

it('repairs a renamed executable only with unique matching file identity', async () => {
  const from = entry('Original')
  const to = { ...from, path: root + '\\Original\\Renamed.exe' }
  const config = settings({ ...opts, accepted: [from.path] }, [])
  await repairMoves(config, [from], async () => 'volume:123')
  await repairMoves(config, [to], async (p) => (p === to.path ? 'volume:123' : ''))
  expect(config.accepted).toEqual([to.path])
})

it('notices a companion ini created after an unbranded executable', () => {
  expect(changedGroup('rename', 'Suite\\Editor\\Editor2.ini')).toBe('suite')
})

it('preserves a manual import across volumes only for a unique identical file and online origin', async () => {
  const from = entry('Example')
  const to = { ...from, path: 'E:\\SampleApps\\Example.exe' }
  const config = settings({ ...opts, accepted: [from.path] }, [])
  const proof = { stamp: 'v1', digest: 'confirmed' }
  const fingerprint = async () => proof
  await repairMoves(config, [from], async () => 'old', fingerprint)
  await repairMoves(config, [to], async () => null, fingerprint)
  const identify = async (p: string) => (p === from.path ? '' : 'new')
  await repairMoves(config, [to], identify, async () => ({ ...proof, digest: 'other' }))
  await repairMoves(config, [to, { ...to, path: 'E:\\Other\\Example.exe' }], identify, fingerprint)
  expect(config.accepted).toEqual([from.path])
  await repairMoves(config, [to], identify, fingerprint)
  expect(config.accepted).toEqual([to.path])
  expect(config.tracked?.[to.path].id).toBe('new')
})

it.runIf(process.platform === 'win32')(
  'verifies real renames, copied siblings and moves with temporary binaries',
  async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ztools-move-'))
    const other = mkdtempSync(
      path.join(
        process.env.ZTOOLS_MOVE_FIXTURE === '1' ? path.resolve('.local-work') : tmpdir(),
        'ztools-copy-'
      )
    )
    try {
      const start = path.join(dir, 'Source.exe')
      const renamed = path.join(dir, 'Renamed.exe')
      const target = path.join(other, 'Renamed.exe')
      const identify = async (file: string) => {
        const s = await stat(file, { bigint: true }).catch(() => null)
        return s ? [s.dev, s.ino, s.birthtimeNs].join(':') : ''
      }
      writeFileSync(start, 'synthetic executable data')
      const config = settings({ ...opts, accepted: [start] }, [])
      const update = async (...files: string[]) =>
        repairMoves(
          config,
          files.map((file) => entry('Tool', { path: file })),
          identify,
          moveProof
        )
      await update(start)
      expect(config.tracked?.[start].proof?.digest).toHaveLength(64)
      await rename(start, renamed)
      await update(renamed)
      expect(config.accepted).toEqual([renamed])
      await copyFile(renamed, target)
      await update(renamed, target)
      expect(config.accepted).toEqual([renamed])
      await unlink(renamed)
      await update(target)
      const differentDrive = path.parse(target).root !== path.parse(start).root
      expect(config.accepted).toEqual([differentDrive ? target : renamed])
      if (differentDrive) expect(config.tracked?.[target].previous).toEqual([renamed, start])
    } finally {
      for (const temp of [dir, other]) rmSync(temp, { recursive: true, force: true })
    }
  }
)

it('refreshes dotted application directories without following ordinary metadata writes', () => {
  expect(changedGroup('rename', 'Collection\\Suite.Pro')).toBe('collection')
  expect(changedGroup('change', 'Collection\\Suite.Pro')).toBe('')
  expect(changedGroup('rename', 'Collection\\notes.log')).toBe('')
})

it('replaces all rows for a fully retried root including an empty uninstall result', () => {
  const old = entry('Missing')
  expect(reconcile([old], [], [old.root], new Map([[key(old.root), new Set()]]))).toEqual([])
  expect(reconcile([old], [], [], new Map([[key(old.root), new Set()]]))).toEqual([old])
})

it.runIf(process.platform === 'win32')(
  'checks a large manual binary and reuses unchanged metadata',
  async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'zt-check-large-'))
    try {
      const file = path.join(dir, 'Large.exe')
      writeFileSync(file, 'example')
      const { truncate } = await import('node:fs/promises')
      await truncate(file, 65 * 1024 * 1024)
      const s = await stat(file, { bigint: true })
      const id = [s.dev, s.ino, s.birthtimeNs].join(':')
      const proof = await moveProof(file, id)
      expect(proof?.digest).toHaveLength(64)
      const spent = { left: 0 }
      expect(await moveProof(file, id, proof, spent)).toBe(proof)
      expect(await moveProof(file, id, undefined, spent)).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
  30000
)

it('retries slow inventory by source, keeps the failed root and checks the index last', async () => {
  const watcher = new PortableDiscovery()
  watcher['active'] = true
  watcher['options'] = settings({ ...opts, roots: [root, 'E:\\SampleApps'] }, [])
  const seen: string[] = []
  watcher['scan'] = async (changes, store, _periodic, retry) => {
    expect(retry).toBe(true)
    seen.push(store ? 'store' : [...changes!.keys()][0] || 'index')
    watcher['failed'] = seen.length === 2
  }
  await watcher['retrySources'](0)
  expect(seen).toEqual(['store', key(root), key('E:\\SampleApps'), 'index'])
  expect(watcher['failed']).toBe(true)
  watcher.stop()
})

it('abandons a split retry when the watcher is stopped', async () => {
  const watcher = new PortableDiscovery()
  watcher['active'] = true
  watcher['options'] = settings({ ...opts, roots: [root] }, [])
  const scan = vi.fn(async () => {
    watcher.stop()
  })
  watcher['scan'] = scan
  await watcher['retrySources'](0)
  expect(scan).toHaveBeenCalledTimes(1)
})
