import path from 'node:path'
import type { Command } from './types'
const win = path.win32
export const indexSource = '@indexed'
/**
 * Limit explicit imports to absolute local executables. The worker also checks PE headers and reparse points.
 * @param file Untrusted path from the launcher.
 * @returns Whether the path can be checked without shell expansion.
 */
export function manualExecutable(file: unknown): file is string {
  return (
    typeof file === 'string' &&
    file.length < 1024 &&
    /^[a-z]:\\[^:*?"<>|\x00-\x1f/]+\.exe$/i.test(file) &&
    win.normalize(file) === file &&
    !/\\(?:windows|windowsapps|system volume information|\$recycle.bin)\\/i.test(file)
  )
}
/**
 * Bound metadata work to plausible stand-alone products. The helper still checks PE, power and junctions.
 * @param items Local index names only.
 * @param roots Configured search roots.
 * @param accepted Manually confirmed entries get first priority.
 * @returns Bounded, distinct candidates for an off-thread metadata read.
 */
export function indexedCandidates(
  items: { name: string; dir: string }[],
  roots: string[],
  accepted: string[]
) {
  const result = new Map<string, { path: string; external: boolean }>()
  const configured = roots.map(key)
  const approved = new Set(accepted.map(key))
  /** Check one path before permitting local metadata inspection.
   * @param file Candidate absolute path.
   * @returns Nothing.
   */
  const add = (file: string) => {
    if (
      !/^[a-z]:\\[^\\]+\\.+\.exe$/i.test(file) ||
      file.length > 255 ||
      /[<>|"*?]/.test(file) ||
      file.slice(2).includes(':') ||
      /\\(?:\.([^\\]*)|windows|users\\public|windowsapps|programdata|appdata|temp|tmp|downloads?|desktop|documents|node_modules|plugins?|resources|drivers?|cache|logs?|backups?|installers?|sdk|libs?|system volume information|\$[^\\]+)\\/i.test(
        file
      )
    )
      return
    const stem = win.parse(file).name
    if (
      stem.length < 3 ||
      /setup|instal|helper|unins|update|service|crash|redist|debug|testhost|reporter|agent|plugin|daemon|bootstrap/i.test(
        stem
      )
    )
      return
    const parent = win.basename(win.dirname(file))
    const external = !configured.some((root) => key(file).startsWith(root + '\\'))
    const match =
      clean(parent) === clean(stem) ||
      clean(win.basename(win.dirname(win.dirname(file)))) === clean(stem)
    if (
      !match &&
      !approved.has(key(file)) &&
      (external ||
        /\\(?:bin|lib|vendor|internal|build|dist|out|support|runtime|modules?|components?)\\/i.test(
          file
        ))
    )
      return
    result.set(key(file), { path: file, external })
  }
  for (const a of accepted.slice(0, 1000)) {
    if (manualExecutable(a)) result.set(key(a), { path: a, external: true })
  }
  for (const item of items) {
    if (result.size >= 160) break
    if (!item.name.includes('\\')) add(win.join(item.dir, item.name))
  }
  return [...result.values()]
}
export interface Entry {
  pairedIni?: boolean
  external?: boolean
  root: string
  group: string
  path: string
  target: string
  gui: boolean
  machine: number
  product?: string
  description?: string
  company?: string
  version?: string
  born: string
}

/**
 * Prove earlier presence only if both a real Start Menu link and its program existed.
 * Cached launcher copies, network shortcuts and timestamps alone are not installation dates.
 * @param apps Live local launch entries.
 * @param rows Files already inventoried on available disks.
 * @param birth Read only the metadata of an original Start Menu shortcut.
 * @returns Upper bounds for prior presence, keyed by launch path.
 */
export async function previousPresence(
  apps: Command[],
  rows: Entry[],
  birth: (file: string) => Promise<number>
): Promise<Map<string, number>> {
  const dates = new Map(rows.map((e) => [key(e.path), Date.parse(e.born)]))
  const bounds = new Map<string, number>()
  for (const a of apps) {
    if (a.installOwner || !a.targetPath || !/\.exe$/i.test(a.targetPath)) continue
    const program = dates.get(key(a.targetPath))
    if (!program || program < 0) continue
    const link = [a.path, ...(a.sourcePaths || [])].find(
      (s) =>
        key(s).startsWith((process.env.SystemDrive || 'C:').toLowerCase() + '\\') &&
        /\\Microsoft\\Windows\\Start Menu\\Programs\\.+\.lnk$/i.test(s)
    )
    if (!link) continue
    try {
      const shortcut = await birth(link)
      if (shortcut > 0) bounds.set(a.path, Math.max(program, shortcut))
    } catch {
      // A missing shortcut is not evidence about the target's installation time.
    }
  }
  return bounds
}
export interface MoveProof {
  stamp: string
  digest: string
}
export interface Options {
  rootsVersion?: number
  enabled: boolean
  roots: string[]
  launchers: boolean
  hideTools: boolean
  appearance?: Record<string, { name?: string; icon?: string }>
  tracked?: Record<string, { id: string; previous: string[]; proof?: MoveProof }>
  accepted: string[]
  ignored: string[]
}
export interface Detected extends Command {
  portableRoot: string
  portableGroup: string
  portableStamp?: string
}
export interface Choice {
  name: string
  path: string
  reason: string
}
export interface StoreEntry {
  name: string
  path: string
  icon: string
  version: string
}
export interface Inventory {
  rows: Entry[]
  store: StoreEntry[]
  roots: string[]
  issues: string[]
  checked: number
}
/**
 * Compare local paths independent of Windows case and trailing separators.
 * @param v Absolute path or application URI.
 * @returns Comparable route.
 */
export const key = (v: string) => win.normalize(v).replace(/\\$/, '').toLowerCase()
/**
 * Normalize product and architecture labels for comparison within a directory.
 * @param s Product or file name.
 * @returns Folded label.
 */
const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/(?:windows|portable|launcher|amd64|x64|x86|arm64|win64|win32|64-bit|32-bit)/gi, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
const aux =
  /(?:^|[ ._-])(?:setup|install|uninstall|update|upgrade|tools?kit|checker|repair|report|uninst|driver|patch|cli|agent|service|crash|sdk|python|console|daemon|server|maintenance|config|shell|test|proxy|tray|debug|support|platform|diagnostics?|examples?|sample|remote|worker|hotkeys|shader|host|settings)(?:[ ._-]|$)|(?:injector|setup|hotkeys|daemon|service|voiceSpace|launcherhelper|debugger|assistant|tray|monitor|renderer|plugin|handler|worker|updater|uninstaller|uninstall|_test|broker|hook|driver|watcher|installer|server|servicehost|toolhost|agent|bootstrapper|patcher|config|crashpad|managerhelper|checker|compiler|host|diagnostics|collector|util|engine)$/i

/**
 * Validate fixed local subdirectories, never UNC shares, relative paths or volume roots.
 * @param data Device settings or an untrusted settings draft.
 * @param defaults First-run application directories.
 * @returns Bounded local configuration.
 */
export function settings(data: Partial<Options> | null, defaults: string[]): Options {
  const values = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.length < 1024) : []
  const roots = new Map<string, string>()
  for (const raw of values(data?.roots ?? defaults)) {
    const r = win.normalize(raw.trim()).replace(/\\$/, '')
    if (
      /^[a-z]:\\[^\\]/i.test(r) &&
      !/[?*"<>|:\x00-\x1f]/.test(r.slice(2)) &&
      !/^[a-z]:\\(?:windows|users|programdata)$/i.test(r)
    )
      roots.set(key(r), r)
  }
  const accepted = values(data?.accepted).slice(0, 1000)
  const appearance: NonNullable<Options['appearance']> = {}
  let left = 4 * 1024 * 1024
  for (const file of accepted) {
    if (!manualExecutable(file)) continue
    const custom = data?.appearance?.[file]
    const name = typeof custom?.name === 'string' ? custom.name.trim().slice(0, 64) : ''
    const png = custom?.icon
    const icon =
      typeof png === 'string' &&
      png.length <= Math.min(left, 100000) &&
      /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(png)
        ? png
        : ''
    left -= icon.length
    if (name || icon) appearance[file] = { name, icon }
  }
  return {
    accepted,
    appearance,
    tracked: data?.tracked || {},
    rootsVersion: 2,
    enabled: data?.enabled !== false,
    roots: [...roots.values()].slice(0, 16),
    launchers: data?.launchers !== false,
    hideTools: data?.hideTools !== false,

    ignored: values(data?.ignored).slice(0, 1000)
  }
}

/**
 * Merge a partial watcher response. A missing or unreadable drive is not an uninstall.
 * @param old Prior verified files.
 * @param incoming Successfully enumerated entries.
 * @param done Roots actually read.
 * @param groups Changed children by root, absent for an entire root.
 * @returns Entries from the new snapshot and unaffected previous children.
 */
export function reconcile(
  old: Entry[],
  incoming: Entry[],
  done: string[],
  groups: Map<string, Set<string>>
): Entry[] {
  const good = new Set(done.map(key))
  const merged = old
    .filter(
      (e) =>
        !good.has(key(e.root)) ||
        (!!groups.get(key(e.root))?.size &&
          !groups.get(key(e.root))!.has((e.group || win.basename(e.path)).toLowerCase()))
    )
    .concat(incoming.filter((e) => good.has(key(e.root))))
  // Incremental walks pass only the dirty folders to PowerShell. An index hit for
  // an untouched sibling must not duplicate or override its authoritative directory row.
  const direct = new Set(merged.filter((e) => e.root !== indexSource).map((e) => key(e.path)))
  return merged.filter((e) => e.root !== indexSource || !direct.has(key(e.path)))
}

/**
 * Pick independent launch targets. Never replace a registered route or execute an unknown script.
 * @param existing Native, package and explicit local entries.
 * @param inventory Files and packages observed on the device.
 * @param options User choices.
 * @param prior Last known catalog, used only for unambiguous moves.
 * @param icon Convert a file path to a renderer icon.
 * @param baseline Roots needing historical backfill.
 * @returns Searchable additions and reviewable candidates.
 */
export function selectApps(
  existing: Command[],
  inventory: Inventory,
  options: Options,
  prior: Command[],
  icon: (v: string) => string,
  baseline: string[]
) {
  const binaries = new Set<string>(),
    paths = new Set<string>(),
    names = new Set<string>(),
    directories = new Set<string>()
  for (const a of existing) {
    for (const f of [
      a.path,
      a.targetPath,
      ...(a.sourcePaths || []),
      ...(a.launchVariants || []).map((x) => x.path)
    ])
      if (f) paths.add(key(f))
    for (const n of [a.name, ...(a.aliases || [])]) if (n) names.add(clean(n))
    if (a.targetPath) {
      directories.add(key(win.dirname(a.targetPath)))
      binaries.add(clean(win.parse(a.targetPath).name))
    }
  }
  const added: Detected[] = [],
    pending: Choice[] = []
  const accept = new Set(options.accepted.map(key)),
    ignore = new Set(options.ignored.map(key))
  if (!options.enabled) return { added, pending }
  const candidates = new Map<
    string,
    {
      entry: Entry
      name: string
      score: number
      reason: string
      weak: boolean
      independent?: boolean
    }[]
  >()
  const roots = new Set(options.roots.map(key))
  // Index only directory components below a configured root, not the whole executable tree per candidate.
  const coveredGroups = new Set<string>()
  const coveredChildren = new Set<string>()
  const longestFirst = [...roots].sort((a, b) => b.length - a.length)
  const installedFolders = new Set<string>()
  for (const dir of directories) {
    installedFolders.add(clean(win.basename(dir)))
    for (const root of roots) {
      if (!dir.startsWith(root + '\\')) continue
      const [top, child] = dir.slice(root.length + 1).split('\\')
      const group = win.join(root, top)
      coveredGroups.add(group)
      if (child) coveredChildren.add(win.join(group, child))
    }
  }
  const companion = new Set(
    inventory.rows
      .filter((r) => /launcher\.exe$/i.test(r.path))
      .map((r) => key(win.dirname(r.path)) + '|' + clean(win.parse(r.path).name))
  )
  for (const e of inventory.rows) {
    const file = key(e.path),
      ext = win.extname(file),
      stem = win.parse(e.path).name,
      id = clean(stem)
    if (
      (e.root !== indexSource && !roots.has(key(e.root))) ||
      inventory.issues.some((r) => key(r) === key(e.root)) ||
      paths.has(file) ||
      ignore.has(file) ||
      (e.target && paths.has(key(e.target)))
    )
      continue
    const explicit = accept.has(file)
    const script = ext === '.bat' || ext === '.cmd',
      link = ext === '.lnk'
    if (
      !explicit &&
      script &&
      !/^(?:start|launch|run)|run$|启动|运行/i.test(stem) &&
      options.hideTools
    )
      continue
    if (!explicit && !options.launchers && (script || link || /launcher/i.test(stem))) continue
    if (e.machine === 43620 && process.arch !== 'arm64') continue
    const folder = clean(e.group || win.basename(e.root)),
      parent = clean(win.basename(win.dirname(e.path)))
    const product = (e.product || '').trim(),
      label = clean(product)
    const related =
      id.length >= 3 &&
      [folder, parent, label].some(
        (n) =>
          n === id ||
          (n.startsWith(id) && n.length - id.length <= 15) ||
          (id.startsWith(n) && n.length >= 4)
      )
    const match =
      id.length >= 3 &&
      (folder === id ||
        parent === id ||
        (folder.startsWith(id) && /^\d/.test(folder.slice(id.length))))
    // Resolve indexed rows against the same physical root as a directory scan.
    const owner =
      e.root === indexSource ? longestFirst.find((r) => file.startsWith(r + '\\')) : key(e.root)
    const parts = owner ? file.slice(owner.length + 1).split('\\') : []
    // Only impose directory ownership on paths the bounded directory walk can visit.
    // Deeper index-only entries retain their own product ranking and review policy.
    const systemRoot = /\\Program Files(?: \(x86\))?$|\\Local\\Programs$/i
    const walkable =
      parts.length === 2 ||
      (parts.length >= 3 &&
        (!systemRoot.test(owner || '') ||
          /^(bin|win64|x64|app|application|program|.*portable)$/i.test(parts[1])) &&
        (parts.length === 3 ||
          (parts.length === 4 && /^(bin|win64|x64|app|application|browser)$/i.test(parts[2]))))
    // Deep index hits bypass the directory walk. Require an independent product
    // identity and keep packaged implementations behind their portable launchers.
    const nestedIndex = e.root === indexSource && !walkable
    const internalRoute =
      /\\(?:components?|source|src|internal|extensions?|modules?|helpers?|vendor|support|assets|resources|redist|runtime|app|runicon)\\/i.test(
        file
      )
    if (
      !explicit &&
      nestedIndex &&
      options.hideTools &&
      (internalRoute ||
        label !== id ||
        parent !== id ||
        !e.company?.trim() ||
        /(?:组件|服务进程|桌面组件|launcher|extract|container|widget)$/i.test(product))
    ) {
      pending.push({
        name: product || stem,
        path: e.path,
        reason: '目录较深或可能为内部组件，请确认'
      })
      continue
    }
    const container = owner && walkable ? win.join(owner, parts[0]) : ''
    const system = systemRoot.test(walkable && owner ? owner : e.root)
    const weak =
      (aux.test(stem) && !(match && e.gui && /monitor$/i.test(stem) && id === label)) ||
      /(?:upgrad(?:e|er)|update|升级工具|更新工具|安装程序|卸载程序)$/i.test(stem) ||
      /srv$|single$|_setup/i.test(stem) ||
      (/^(?:microsoft|windows|adobe|dell|google|intel|apple|nvidia|common files|android|java|steam|git|wps office|jetbrains|sdk|.*mcp|.*readtest|.*pipewatch|.*workbench|.*installer.*|.*-src|.*-server|.*recovery|.*proxy|.*framework)/i.test(
        e.group
      ) &&
        !match)
    // Only a self-identifying GUI product can split a collection into independent
    // children. A registered root or registered child still owns its support tools.
    const child = container && parts.length >= 3 ? win.join(container, parts[1]) : ''
    const separate =
      !!child &&
      !system &&
      !e.external &&
      !weak &&
      e.gui &&
      ext === '.exe' &&
      id.length >= 3 &&
      clean(parts[1]) === id &&
      label === id &&
      !/(?:helper|launcher|(?:^|[ ._-])tools?)$/i.test(stem) &&
      !directories.has(container) &&
      !coveredChildren.has(child)
    if (!explicit && !separate && coveredGroups.has(container) && options.hideTools) continue
    if (
      !explicit &&
      /plugin-container|hpatchz|deleteself|crashpad|WerFault|vc_update|^unins\d/i.test(stem)
    )
      continue
    const duplicate =
      (system && installedFolders.has(id) && !!id) ||
      binaries.has(id) ||
      directories.has(key(win.dirname(e.path))) ||
      names.has(id) ||
      (!!label && names.has(label))
    if (!explicit && /(?:upgrad(?:e|er)|update|升级工具|更新工具|安装程序|卸载程序)$/i.test(stem))
      continue
    if (!explicit && !link && options.hideTools && (duplicate || weak) && !match && !script)
      continue
    const arch = e.machine === 34404 ? 3 : e.machine === 332 ? 0 : 1
    // A matching folder and executable are stronger than an unrelated framework product.
    const preferFile =
      (match || explicit) && !!label && label !== id && !label.includes(id) && !id.includes(label)
    const verifiedExternal =
      e.external &&
      parent === id &&
      e.gui &&
      !weak &&
      match &&
      label === id &&
      !!e.company?.trim() &&
      !/\\(?:old|archive|backup|build|dist|out|release[s]?|test[s]?|bin|vendor|unpacked|packages|portableapps\.com)\\/i.test(
        file
      )
    const name =
      link || preferFile
        ? stem.replace(/^(start|launch|启动)\s+/i, '')
        : product &&
            product.length < 58 &&
            !/^(?:electron|application|microsoft® windows|java|setup|windows|python|default|mozilla firefox|node\.js|qt)/i.test(
              product
            )
          ? product.replace(/ (?:32|64)-bit for .+$/i, '')
          : stem.replace(/[-_.](?:x64|x86|arm64|launcher)$/i, '')
    // Only promote a lone direct GUI product in a configured non-system directory.
    const release = /^([a-z][a-z0-9]{3,})[-_. ](?:windows|win64|win32)[-_. ]v?\d+(?:\.\d+)+$/i.exec(
      stem
    )?.[1]
    const format = /^([a-z]{3,})(?=[0-9_. -])/i.exec(stem)?.[1]
    // No product metadata: require independent evidence in the same user-configured folder.
    const standalone =
      !!owner &&
      !system &&
      !weak &&
      !internalRoute &&
      !e.external &&
      !duplicate &&
      !product &&
      e.gui &&
      ext === '.exe' &&
      ((parts.length === 2 &&
        !!release &&
        !aux.test(release) &&
        win
          .basename(win.dirname(e.path))
          .split(/[-_. ]/)[0]
          .toLowerCase() === release.toLowerCase()) ||
        (parts.length === 3 &&
          !!format &&
          !!e.pairedIni &&
          win
            .basename(win.dirname(e.path))
            .toLowerCase()
            .split(/[^a-z]+/)
            .includes(format.toLowerCase())))
    const independent =
      !!owner &&
      parts.length === 2 &&
      !system &&
      !internalRoute &&
      !e.external &&
      !link &&
      !script &&
      e.gui &&
      !weak &&
      !!e.company?.trim() &&
      label.length >= 3 &&
      name === product &&
      !/helper|service|setup|installer|launcher|runtime|toolkit|driver|server|组件|服务|安装|卸载|更新|配置/i.test(
        product + ' ' + stem
      )
    const score =
      (link ? 95 : 0) +
      (explicit ? 1000 : 0) +
      (match ? 50 : 0) +
      (related ? 18 : 0) +
      (e.gui ? 12 : 0) +
      (product ? 6 : 0) +
      arch -
      (/launcher/i.test(stem) ? 18 : 0)
    const reason =
      explicit || standalone
        ? ''
        : e.external && !verifiedExternal
          ? '应用目录外的索引入口，请确认来源'
          : script
            ? '脚本入口'
            : link
              ? '快捷方式，确认后保留原参数'
              : duplicate || names.has(clean(name))
                ? '可能是其他安装副本'
                : weak
                  ? '可能是附属工具'
                  : !e.gui &&
                      !(match && label === id && companion.has(key(win.dirname(e.path)) + '|' + id))
                    ? '命令行或特殊入口'
                    : system && !match
                      ? '系统目录中的工具'
                      : !match &&
                          (!label ||
                            !product ||
                            !e.gui ||
                            !folder ||
                            /srv$|single$|[._-]setup/i.test(stem))
                        ? '需确认主程序'
                        : !related && !product
                          ? '缺少产品信息'
                          : !match && !related && !label.startsWith(folder) && !independent
                            ? '目录与程序名称不一致'
                            : ''
    // Preserve architecture and alternative launch ranking within the product.
    const bucket = separate ? child : key(win.join(e.root, e.group || stem))
    const group = candidates.get(bucket) || []
    group.push({
      entry: e,
      name: standalone && release ? release : name,
      score,
      reason,
      weak,
      independent: standalone || (independent && !match && !related && !label.startsWith(folder))
    })
    candidates.set(bucket, group)
  }
  for (const group of candidates.values()) {
    const ordered = group.sort(
      (a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path)
    )
    const seen = new Set<string>()
    for (const { entry: e, name, reason, score, independent } of ordered) {
      const file = key(e.path),
        id = clean(name),
        explicit = accept.has(file)
      if (
        paths.has(file) ||
        (e.target && paths.has(key(e.target))) ||
        (!explicit && (seen.has(id) || !id))
      )
        continue
      seen.add(id)
      if (
        !explicit &&
        (reason || (group.length > 1 && independent) || score < ordered[0].score || names.has(id))
      ) {
        if (
          !options.hideTools ||
          score === ordered[0].score ||
          /\.lnk$/i.test(e.path) ||
          (/\.(cmd|bat)$/i.test(e.path) &&
            /^(?:start|launch|run)|run$/i.test(win.parse(e.path).name))
        )
          pending.push({ name, path: e.path, reason: reason || '同目录其他入口' })
        continue
      }
      const target = e.target || e.path
      const previous = prior.filter(
        (a): a is Detected => 'portableRoot' in a && key(a.path) === file
      )[0]
      added.push({
        name,
        path: e.path,
        targetPath: target,
        icon: icon(target),
        targetProductName: e.product || undefined,
        targetPublisher: e.company || undefined,
        targetVersion: e.version || undefined,
        aliases: [
          ...new Set([win.parse(e.path).name, e.description || '', e.group, e.product || ''])
        ].filter((n) => n && n !== name && n.length <= 48),
        portableRoot: e.root,
        portableGroup: e.group,
        portableStamp: e.born,
        ...(e.root === indexSource || baseline.includes(key(e.root)) || (explicit && !previous)
          ? { unknownOriginalDate: true }
          : {})
      })
      names.add(id)
      paths.add(file)
      paths.add(key(target))
    }
  }
  for (const a of added) {
    const prev = prior.find((x) => key(x.path) === key(a.path))
    if (prev?.previousLaunchPaths) a.previousLaunchPaths = prev.previousLaunchPaths
    if (!a.targetProductName || prior.some((x) => key(x.path) === key(a.path))) continue
    /**
     * Require a single product and executable match before carrying a retired route forward.
     * @param x Earlier catalog entry.
     * @returns Whether it represents the same product binary.
     */
    const same = (x: Command) =>
      x.targetPublisher === a.targetPublisher &&
      x.targetProductName === a.targetProductName &&
      win.basename(x.path) === win.basename(a.path)
    const old = prior.filter((x) => 'portableRoot' in x && same(x))
    if (
      old.length === 1 &&
      added.filter(same).length === 1 &&
      !paths.has(key(old[0].path)) &&
      !inventory.rows.some((e) => key(e.path) === key(old[0].path))
    )
      a.previousLaunchPaths = [old[0].path, ...(old[0].previousLaunchPaths || [])]
  }
  for (const item of inventory.store) {
    if (paths.has(key(item.path)) || names.has(clean(item.name)) || !item.path.startsWith('uwp:'))
      continue
    added.push({
      name: item.name,
      path: item.path,
      icon: icon(item.icon),
      targetVersion: item.version,
      portableRoot: 'store',
      portableGroup: '',
      unknownOriginalDate: baseline.includes('store')
    })
    names.add(clean(item.name))
  }
  const accepted = new Map(options.accepted.map((f) => [key(f), f]))
  for (const app of added) {
    const file = accepted.get(key(app.path))
    if (!file) continue
    const custom = options.appearance?.[file]
    if (custom?.name && custom.name !== app.name) {
      app.aliases = [...new Set([app.name, ...(app.aliases || [])])]
      app.name = custom.name
    }
    if (custom?.icon) app.icon = custom.icon
    const previous = options.tracked?.[file]?.previous
    if (previous?.length) app.previousLaunchPaths = previous
  }
  return { added, pending }
}

/**
 * Carry explicit approval only across a unique file identity or a verified cross-volume move. Never guess from labels.
 * @param options Local user choices.
 * @param rows Verified discovery results.
 * @param identify File identity, empty for missing and null for inaccessible.
 * @param fingerprint Optional bounded full-content check for explicitly imported files.
 * @returns Resolves after refreshing local identities and aliases.
 */
export async function repairMoves(
  options: Options,
  rows: Entry[],
  identify: (p: string) => Promise<string | null>,
  fingerprint?: (file: string, id: string, prior?: MoveProof) => Promise<MoveProof | undefined>
) {
  const byPath = new Map(rows.map((r) => [key(r.path), r]))
  const tracked: NonNullable<Options['tracked']> = {}
  const reserved = new Set([...options.accepted, ...options.ignored].map(key))
  const cache = new Map<string, Promise<string | null>>()
  // Match renames by file identity. Only a previously verified import is eligible across drives.
  const candidates = [...byPath.values()].filter((r) => manualExecutable(r.path))
  const comparable = (a: string, b: string) =>
    a.slice(0, 2).toLowerCase() === b.slice(0, 2).toLowerCase() &&
    (win.basename(a).toLowerCase() === win.basename(b).toLowerCase() ||
      key(win.dirname(a)) === key(win.dirname(b)))
  for (const [i, file] of options.accepted.entries()) {
    if (!manualExecutable(file)) continue
    const prior = options.tracked?.[file]
    const cross =
      prior?.proof && fingerprint && !byPath.has(key(file))
        ? candidates.filter(
            (r) =>
              r.path.slice(0, 2).toLowerCase() !== file.slice(0, 2).toLowerCase() &&
              win.basename(r.path).toLowerCase() === win.basename(file).toLowerCase()
          )
        : []
    if (!byPath.has(key(file))) {
      if (!prior) continue
      tracked[file] = prior
      // Do not wake a sleeping disk merely because an old entry was not enumerated.
      if (!cross.length && !candidates.some((r) => comparable(file, r.path))) continue
    }
    const id = await identify(file)
    if (id) {
      const proof =
        byPath.has(key(file)) && fingerprint
          ? await fingerprint(file, id, prior?.proof)
          : prior?.id === id
            ? prior.proof
            : undefined
      tracked[file] = { id, previous: prior?.previous || [], proof }
      continue
    }
    if (!prior) continue
    tracked[file] = prior
    if (id === null || byPath.has(key(file))) continue
    const matches: string[] = []
    for (const r of candidates) {
      if (!comparable(file, r.path)) continue
      if (!cache.has(r.path)) cache.set(r.path, identify(r.path))
      if ((await cache.get(r.path)) === prior.id) matches.push(r.path)
    }
    // A missing drive, copied sibling, ignored route or different build must not inherit a shortcut.
    let nextId = prior.id
    let proof = prior.proof
    if (
      !matches.length &&
      cross.length === 1 &&
      proof &&
      fingerprint &&
      !reserved.has(key(cross[0].path))
    ) {
      const candidate = cross[0].path
      const candidateId = await identify(candidate)
      if (!candidateId) continue
      const checked = await fingerprint(candidate, candidateId)
      if (!checked || checked.digest !== proof.digest || (await identify(file)) !== '') continue
      nextId = candidateId
      proof = checked
      matches.push(candidate)
    }
    if (matches.length !== 1 || reserved.has(key(matches[0]))) continue
    const dest = matches[0]
    options.accepted[i] = dest
    reserved.add(key(dest))
    tracked[dest] = {
      id: nextId,
      proof,
      previous: [file, ...prior.previous.filter((p) => key(p) !== key(dest))].slice(0, 16)
    }
    delete tracked[file]
    if (options.appearance?.[file]) {
      options.appearance[dest] = options.appearance[file]
      delete options.appearance[file]
    }
  }
  options.tracked = tracked
}

/**
 * Keep periodic sweeps cheap without suppressing manual scans or watcher changes.
 * @param paths Indexed candidates.
 * @returns Stable path signature independent of index order.
 */
export function sweepKey(paths: { path: string }[]): string {
  return JSON.stringify(paths.map((e) => key(e.path)).sort())
}
