/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type -- Node-only local recovery utility with documented return values. */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { open } = require('lmdb')
const project = path.resolve(__dirname, '../..')
const staging = path.join(project, '.local-work', 'installation-events')

/**
 * Bundle the actual scanner and renderer selectors for a local audit. Never evaluate backup code.
 * @returns {object} The current checkout's event and presentation functions.
 */
function selectors() {
  const { buildSync } = require('node:module').createRequire(require.resolve('vite'))('esbuild')
  const outfile = path.join(staging, 'history-tools.cjs')
  buildSync({
    absWorkingDir: project,
    outfile,
    platform: 'node',
    format: 'cjs',
    bundle: true,
    alias: { '@shared': path.join(project, 'src/shared') },
    stdin: {
      resolveDir: project,
      contents: [
        'src/main/core/commandScanner/installHistory',
        'src/main/core/commandScanner/installMetadata',
        'src/main/core/commandScanner/releaseCopies',
        'src/shared/homeApplications',
        'src/shared/pluginSettings',
        'src/main/core/commands/catalog',
        'src/shared/recentInstallations'
      ]
        .map((name) => "export * from './" + name + "'")
        .join('\n')
    }
  })
  return require(outfile)
}

/**
 * Open only the device cache of an explicitly selected profile, never account/plugin content.
 * @param {string} profile Profile path.
 * @param {boolean} live Whether current search exclusions should be applied to the audit.
 * @returns {Promise<object|null>} A launch inventory, or null for an absent/empty snapshot.
 */
async function inventory(profile, live = false) {
  const folder = path.join(profile, 'lmdb', 'device')
  if (!fs.existsSync(path.join(folder, 'data.mdb'))) return null
  const env = open({
    path: folder,
    readOnly: true,
    maxDbs: 6,
    compression: false,
    encoding: 'binary'
  })
  try {
    const db = env.openDB({ name: 'main', encoding: 'string', create: false })
    const read = (key) => JSON.parse(db.get('ZTOOLS/' + key) || 'null')?.data
    const apps = read('cached-commands')
    if (!Array.isArray(apps) || !apps.length) return null
    return {
      apps,
      packages: read('cached-uwp-package-snapshot') || [],
      localAppSearchEnabled: !live || read('settings-general')?.localAppSearch !== false,
      disabledCommands: live ? read('disable-commands') || [] : [],
      disabledPlugins: live ? read('disabled-plugins') || [] : [],
      history: live ? read('application-install-history-v1') : undefined
    }
  } finally {
    await env.close()
  }
}

/**
 * Look up the creation of an app-specific folder only for a newly observed candidate.
 * Never inspect network shares, unfixed drives or arbitrary shortcut contents.
 * @param {object} app Active application.
 * @param {object} report Registration and package metadata.
 * @param {Set<string>} volumes Explicitly allowed workspace/system volumes.
 * @returns {number|undefined} A corroborating timestamp, never primary evidence by itself.
 */
function directoryEvidence(app, report, volumes) {
  if (app.path.startsWith('uwp:')) return report.packageDates?.[app.path.slice(4).split('!')[0]]
  let folder
  if (app.applicationId?.startsWith('["androws",')) {
    let id
    try {
      id = JSON.parse(app.applicationId)[3]
    } catch {
      return
    }
    if (!/^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/i.test(id)) return
    folder = path.join(process.env.APPDATA, 'Tencent', 'Androws', 'apps', id)
  } else {
    const target = app.targetPath || app.path
    if (!/^[a-z]:[\\/].+\.exe$/i.test(target)) return
    folder = path.dirname(target)
  }
  if (!volumes.has(path.parse(folder).root.toUpperCase())) return
  try {
    const details = fs.lstatSync(folder)
    if (details.isDirectory() && !details.isSymbolicLink()) return details.birthtimeMs
  } catch {
    /* Unavailable metadata never authorizes promotion. */
  }
}

/**
 * Reconstruct conservative additions and version changes. Only the explicitly nominated
 * output receives hashed history, never the source profile or a backup.
 * @param {string[]} args Backup root and current profile, optional --registry, --review and --seed.
 * @returns {Promise<void>} Prints aggregate counts and, only on request, local review labels.
 * @throws {Error} Invalid arguments, missing baseline, invalid registrations or unsafe output.
 */
async function main(args) {
  const [backups, profile, ...flags] = args
  if (
    !backups ||
    !profile ||
    flags.some(
      (f) => !['--registry', '--review', '--seed'].includes(f) && !/^--volume=[a-z]:$/i.test(f)
    )
  )
    throw new Error(
      'Expected <backups-folder> <profile-folder> [--registry] [--review] [--seed] [--volume=X:]'
    )
  if (flags.includes('--seed') && !flags.includes('--registry'))
    throw new Error('History import requires corroborated registration data')
  const lib = selectors()
  const current = await inventory(profile, true)
  if (!current) throw new Error('Missing current device inventory')
  const now = Date.now()
  let history
  let snapshots = 0
  const names = fs
    .readdirSync(backups, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{8}-\d{6}$/.test(d.name))
    .map((d) => d.name)
    .sort()
  for (const name of names) {
    const stamp = new Date(
      +name.slice(0, 4),
      +name.slice(4, 6) - 1,
      +name.slice(6, 8),
      +name.slice(9, 11),
      +name.slice(11, 13),
      +name.slice(13, 15)
    ).getTime()
    if (stamp > now || now - stamp > 100 * 86400000) continue
    const data = await inventory(path.join(backups, name, 'profile'))
    if (!data) continue
    // Legacy discovery clocks are not installer dates. The replay uses actual snapshot bounds.
    const apps = lib.foldReleaseCopies(data.apps)
    for (const app of apps) delete app.installedAtMs
    history = lib.advanceInstallHistory(history, apps, {
      now: stamp,
      packages: data.packages,
      replay: true
    })
    snapshots++
  }
  if (snapshots < 2) throw new Error('Two historical inventories are required for migration')
  const cachedApps = lib.foldReleaseCopies(current.apps)
  const currentApps = cachedApps.map((app) => ({ ...app }))
  if (flags.includes('--registry')) {
    // Registry-only mode never runs a candidate, enumerates installation disks or reads command history.
    const powershell = path.join(
      process.env.SystemRoot,
      'System32/WindowsPowerShell/v1.0/powershell.exe'
    )
    const report = JSON.parse(
      execFileSync(
        powershell,
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          path.join(project, 'resources/windows-installed-apps.ps1'),
          '-RegistrationDetailsOnly'
        ],
        { windowsHide: true, input: '', timeout: 20000, maxBuffer: 8388608, encoding: 'utf8' }
      ).replace(/^\uFEFF/, '')
    )
    if (!report.complete || !Array.isArray(report.registrations) || !report.registrations.length)
      throw new Error('Incomplete Windows registration scan')
    for (const app of currentApps) delete app.installedAtMs
    lib.attachInstallMetadata(currentApps, report.registrations, report.componentRoots)
    const provisioned = new Set((report.provisioned || []).map((id) => id.toLowerCase()))
    const volumes = new Set([process.env.SystemDrive.toUpperCase() + '\\'])
    for (const flag of flags)
      if (flag.startsWith('--volume=')) volumes.add(flag.slice(9).toUpperCase() + '\\')
    const known = lib.applyInstallHistory(currentApps, history)
    currentApps.forEach((app, i) => {
      const family = app.path.slice(4).split('!')[0].toLowerCase()
      if (app.path.startsWith('uwp:') && provisioned.has(family)) app.installComponent = true
      if (known[i].installActivity.detected || !known[i].installActivity.version)
        app.installEvidenceMs = directoryEvidence(app, report, volumes)
    })
  }
  history = lib.advanceInstallHistory(history, currentApps, {
    now,
    packages: current.packages,
    replay: true
  })
  // A backup interval is too coarse to advertise an uncorroborated historical install.
  // Future complete live scans can identify new entries immediately.
  if (flags.includes('--registry'))
    for (const entry of history.records) {
      if (!entry.installed && !entry.estimated) {
        delete entry.detected
        delete entry.after
      }
    }
  if (!lib.isInstallHistory(history)) throw new Error('Invalid reconstructed ledger')
  /**
   * Mirror a cold cache read and a completed inventory using the same UI selectors.
   * @param {object[]} apps Current command rows.
   * @param {object} state Selected ledger.
   * @returns {object[]} Visible, deduplicated launch entries.
   */
  function projectApps(apps, state) {
    // Use the same enabled canonical entries as the main command service.
    const catalog = lib.buildCommandCatalog({
      apps,
      localAppSearchEnabled: current.localAppSearchEnabled,
      disabledCommands: lib.normalizeConfigList(current.disabledCommands),
      disabledPlugins: lib.normalizeConfigList(current.disabledPlugins),
      settings: [],
      plugins: [],
      aliases: {},
      localShortcuts: [],
      enabledMainPushPlugins: []
    })
    const entries = lib.uniqueHomeApps(
      catalog.commands.filter((item) => item.subType === 'app' && item.name === item.originalName)
    )
    return lib.applyInstallHistory(entries, state)
  }
  const visible = projectApps(currentApps, history)
  const plain = lib.recentlyInstalledApps(visible, {}, now)
  const all = lib.recentlyInstalledApps(visible, { showAppUpdates: true }, now)
  const cold = projectApps(cachedApps, history)
  const coldPlain = lib.recentlyInstalledApps(cold, {}, now)
  const coldAll = lib.recentlyInstalledApps(cold, { showAppUpdates: true }, now)
  const subsequent = lib.advanceInstallHistory(history, currentApps, {
    now: now + 1,
    packages: current.packages
  })
  const warm = lib.recentlyInstalledApps(
    projectApps(currentApps, subsequent),
    { showAppUpdates: true },
    now + 1
  )
  /**
   * Compare result order and status locally without logging file paths.
   * @param {object[]} rows Display rows for one phase.
   * @returns {string} A deterministic, in-memory representation.
   */
  const summary = (rows) => JSON.stringify(rows.map((app) => [app.path, app.installDisplay]))
  if (summary(warm) !== summary(all))
    throw new Error('Repeated inventory changed the installation view')
  const sameCold = summary(coldPlain) === summary(plain) && summary(coldAll) === summary(all)
  console.log(
    JSON.stringify({
      snapshots,
      visible: visible.length,
      new: plain.length,
      updates: all.length - plain.length,
      coldNew: coldPlain.length,
      coldUpdates: coldAll.length - coldPlain.length,
      sameCold,
      days: [7, 30, 90, 0].map(
        (installDays) => lib.recentlyInstalledApps(visible, { installDays }, now).length
      )
    })
  )
  if (flags.includes('--review')) {
    // Explicit local console audit only. Do not persist names or paths in the seed.
    for (const app of all) {
      const e = app.installActivity
      const event = e.updated || e.installed || e.estimated || e.detected
      console.log(
        [
          app.installDisplay,
          e.updated ? 'change' : e.installed ? 'registered' : e.estimated ? 'estimate' : 'observed',
          new Date(event).toLocaleDateString('sv-SE'),
          app.name,
          e.from || '',
          e.version || ''
        ].join('|')
      )
    }
  }
  if (flags.includes('--seed')) {
    if (!sameCold) throw new Error('Review inconsistent installation results before importing')
    if (current.history) throw new Error('This profile already has installation history')
    const target = path.join(staging, 'install-history-seed-v1.json')
    if (!history.records.length || Buffer.byteLength(JSON.stringify(history)) > 8388608)
      throw new Error('Invalid seed size')
    fs.writeFileSync(target, JSON.stringify(history), { flag: 'wx', mode: 0o600 })
    console.log('Created a one-time local seed. No profile or backup was modified.')
  }
}
main(process.argv.slice(2)).catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
