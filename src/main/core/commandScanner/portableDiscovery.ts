import { loadEverythingEndpoint, queryEverything } from '../fileSearch/everythingClient'
import { app } from 'electron'
import { stat, open, lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { toZToolsIconUrl } from '../../common/iconUtils'
import { isBackgroundTest } from '../backgroundTestMode'
import {
  key,
  manualExecutable,
  repairMoves,
  sweepKey,
  indexedCandidates,
  indexSource,
  settings,
  reconcile,
  selectApps,
  previousPresence,
  type MoveProof,
  type Options,
  type Inventory,
  type Choice
} from './portableSelection'
import type { Command } from './types'

export const configKey = 'portable-discovery-v1'
const run = promisify(execFile)
const toolsRoot = 'D:\\Tools'
const defaults = [
  toolsRoot,
  'D:\\APP',
  process.env.ProgramFiles,
  process.env['ProgramFiles(x86)'],
  path.join(process.env.LOCALAPPDATA || '', 'Programs')
].filter((x): x is string => !!x)
/**
 * Exclude fixtures and unsupported hosts from live discovery.
 * @returns True only in a normal Windows session.
 */
const supported = () =>
  process.platform === 'win32' &&
  !process.env.VITEST &&
  !isBackgroundTest() &&
  process.env.ZTOOLS_E2E !== '1'
/**
 * Check a watcher notification before queueing a bounded refresh.
 * @param event Windows notification kind.
 * @param relative Filename relative to the watched directory.
 * @returns Changed top-level bucket or empty string for irrelevant events.
 */
export function changedGroup(event: string, relative: string): string {
  const parts = relative.split(/[\\/]/)
  if (
    parts.length > 4 ||
    parts.some((x) =>
      /^(?:\.git|node_modules|logs?|cache|user data|data|temp|resources|locales|plugins?|\.venv)$/i.test(
        x
      )
    )
  )
    return ''
  // A whole directory moved into a collection has no child executable event on Windows.
  const movedFolder =
    event === 'rename' &&
    (parts.length === 1 ||
      (parts.length === 2 &&
        !/\.(?:log|tmp|bak|old|txt|json|cfg|xml|ini|db|dat|zip|7z|rar|png|jpg|dll|md|csv|pdf|html|js|css)$/i.test(
          parts[1]
        )) ||
      (parts.length === 3 && /^(bin|win64|x64|app|application|browser)$/i.test(parts[2])))
  // A sidecar can be extracted after the executable. Ignore ordinary INI writes.
  const sidecar =
    event === 'rename' && parts.length === 3 && /^[a-z]{3,}[0-9_. -].*\.ini$/i.test(parts[2])
  if (!/\.(exe|cmd|bat|lnk)$/i.test(relative) && !movedFolder && !sidecar) return ''
  return parts[0].toLowerCase()
}

/**
 * Cache complete hashes for manual imports only. Bound I/O and discard files changed during reads.
 * @param file Verified local application path.
 * @param id Volume, file number and creation stamp.
 * @param prior Previously verified content for an unchanged file.
 * @param budget Shared allowance for newly hashed large files in a scan.
 * @returns A stable content proof, or undefined for unsupported files.
 */
export async function moveProof(
  file: string,
  id: string,
  prior?: MoveProof,
  budget = { left: 256 * 1024 * 1024 }
): Promise<MoveProof | undefined> {
  try {
    const info = await lstat(file, { bigint: true })
    if (
      !info.isFile() ||
      info.size < 1n ||
      info.size > 256n * 1024n * 1024n ||
      [info.dev, info.ino, info.birthtimeNs].join(':') !== id
    )
      return
    const stamp = [id, info.size, info.mtimeNs, info.ctimeNs].join(':')
    if (prior?.stamp === stamp) return prior
    // Unchanged files cost nothing. Defer excess large reads to later scans.
    if (info.size > 64n * 1024n * 1024n) {
      if (Number(info.size) > budget.left) return
      budget.left -= Number(info.size)
    }
    const handle = await open(file, 'r')
    try {
      const hash = createHash('sha256')
      let count = 0
      for await (const chunk of handle.createReadStream({
        autoClose: false,
        end: Number(info.size) - 1
      })) {
        hash.update(chunk)
        count += chunk.length
      }
      const after = await handle.stat({ bigint: true })
      if (
        count !== Number(info.size) ||
        after.ino !== info.ino ||
        after.dev !== info.dev ||
        after.size !== info.size ||
        after.mtimeNs !== info.mtimeNs ||
        after.ctimeNs !== info.ctimeNs
      )
        return
      return { stamp, digest: hash.digest('hex') }
    } finally {
      await handle.close()
    }
  } catch {
    return undefined
  }
}

export class PortableDiscovery {
  /**
   * Cross-check a supplemental refresh against old local Start Menu entries.
   * @param apps Searchable launchers.
   * @returns Prior presence bounds, never a fabricated installation date.
   */
  public priorPresence(apps: Command[]): Promise<Map<string, number>> {
    return previousPresence(
      apps,
      this.inventory.rows,
      async (file) => (await stat(file)).birthtimeMs
    )
  }

  private options = settings(null, defaults)
  private inventory: Inventory = { rows: [], store: [], roots: [], issues: [], checked: 0 }
  private pending: Choice[] = []
  private baseline: string[] = []
  private watchers = new Map<string, FSWatcher>()
  private changed = new Map<string, Set<string>>()
  private timer?: NodeJS.Timeout
  private onRename?: (file: string) => void
  private sweep?: NodeJS.Timeout
  private startup?: NodeJS.Timeout
  private timeoutRetry?: NodeJS.Timeout
  private running: Promise<void> = Promise.resolve()
  private generation = 0
  private active = false
  private refresh?: () => Promise<void>
  private known?: () => Command[]
  private save?: (options: Options & { observed: string[] }) => void
  private observed: string[] = []
  private lastProbe = ''
  private probeAt = 0
  private lastIndexScan = 0
  private busy = false
  private failed = false

  /**
   * Bind only the production app watcher. Tests never discover the real machine.
   * @param stored Machine preferences and already observed roots.
   * @param known Current inventory excluding previous supplements.
   * @param save Local preference writer.
   * @param refresh Serialized catalog writer.
   * @param onRename Fast validation of a changed route before the delayed inventory walk.
   * @returns No value.
   */
  start(
    stored: (Partial<Options> & { observed?: string[] }) | null,
    known: () => Command[],
    save: (config: Options) => void,
    refresh: () => Promise<void>,
    onRename?: (file: string) => void
  ): void {
    if (!supported()) return
    this.stop()
    this.inventory = { rows: [], store: [], roots: [], issues: [], checked: 0 }
    this.active = true
    this.options = settings(stored, defaults)
    // Import the new default once. Subsequent removals in settings are deliberate.
    if (
      stored &&
      !stored.rootsVersion &&
      this.options.roots.length < 16 &&
      !this.options.roots.map(key).includes(key(toolsRoot))
    )
      this.options.roots.push(toolsRoot)
    this.sweep = setInterval(() => {
      if (
        this.active &&
        this.options.enabled &&
        !this.busy &&
        Date.now() - this.lastIndexScan >= 300000
      )
        void this.scan(new Map(), false, true)
    }, 300000)
    this.observed = Array.isArray(stored?.observed) ? stored.observed : []
    this.onRename = onRename
    this.refresh = refresh
    this.save = save
    this.known = known
    this.startup = setTimeout(() => void this.scan(), 4000)
  }
  /**
   * Release all handles and invalidate in-flight results at shutdown.
   * @returns No value.
   */
  stop(): void {
    this.onRename = undefined
    clearInterval(this.sweep)
    clearTimeout(this.startup)
    this.cancelTimeoutRetry()
    this.active = false
    this.generation++
    clearTimeout(this.timer)
    this.changed.clear()
    for (const w of this.watchers.values()) w.close()
    this.watchers.clear()
  }
  /** Discard recovery when settings change or a full inventory succeeds. */
  private cancelTimeoutRetry(): void {
    clearTimeout(this.timeoutRetry)
    this.timeoutRetry = undefined
  }
  /**
   * Publish complete sources individually after a combined timeout.
   * @param generation Owning watcher generation.
   * @returns Completes when all sources were attempted or the watcher was stopped.
   */
  private async retrySources(generation: number): Promise<void> {
    const roots = [...this.options.roots]
    let incomplete = false
    // Keep package updates independent from slow physical disks.
    await this.scan(new Map(), true, false, true)
    for (const root of roots) {
      if (!this.active || generation !== this.generation) return
      incomplete ||= this.failed
      await this.scan(new Map([[key(root), new Set<string>()]]), false, false, true)
    }
    if (!this.active || generation !== this.generation) return
    incomplete ||= this.failed
    // Defer cross-volume matching until all root snapshots have been reconciled.
    await this.scan(new Map(), false, false, true)
    if (this.active && generation === this.generation && incomplete) this.failed = true
  }
  /**
   * Coalesce simultaneous timeouts into one delayed scan.
   * @param generation Watch session that launched the process.
   * @returns Nothing.
   */
  private retryTimeout(generation: number): void {
    if (!this.active || generation !== this.generation || this.timeoutRetry) return
    this.timeoutRetry = setTimeout(() => {
      this.timeoutRetry = undefined
      if (this.active && generation === this.generation)
        void this.scan(undefined, false, false, true)
    }, 30000)
    this.timeoutRetry.unref?.()
  }
  /**
   * Subscribe only to verified local roots, without walking their contents in the main process.
   * @param roots Successfully opened fixed directories.
   * @returns No value.
   */
  private observe(roots: string[]): void {
    for (const root of roots) {
      if (this.watchers.has(root)) continue
      try {
        const watcher = watch(root, { recursive: true, persistent: false }, (event, file) => {
          const g = changedGroup(event, file || '')
          if (!g) return
          if (event === 'rename' && file) this.onRename?.(path.join(root, file))
          const groups = this.changed.get(key(root)) || new Set<string>()
          groups.add(g)
          this.changed.set(key(root), groups)
          clearTimeout(this.timer)
          this.timer = setTimeout(() => {
            const changes = this.changed
            this.changed = new Map()
            void this.scan(changes)
          }, 3500)
        })
        watcher.on('error', () => {
          watcher.close()
          this.watchers.delete(root)
          this.failed = true
        })
        this.watchers.set(root, watcher)
      } catch {
        this.failed = true
      }
    }
  }
  /**
   * Refresh after a package notification without walking filesystem roots.
   * @returns No value.
   */
  packages(): void {
    if (this.active && this.options.enabled && this.inventory.checked)
      void this.scan(new Map(), true)
  }
  /**
   * Serialize low-priority directory reads outside the application cache writer.
   * @param changes Optional changed top-level folders.
   * @param periodic Low-frequency index sweep.
   * @param retry Recovery attempt after a timeout.
   * @param storeOnly Recheck packaged routes only.
   * @returns Resolves even if a drive is unavailable.
   */
  private scan(
    changes?: Map<string, Set<string>>,
    storeOnly = false,
    periodic = false,
    retry = false
  ): Promise<void> {
    const generation = this.generation
    // Isolate retry budgets only after a full scan exceeded its deadline.
    if (retry && !changes && this.active && this.options.enabled)
      return this.retrySources(generation)
    this.running = this.running
      .then(async () => {
        if (!this.active || generation !== this.generation) return
        this.busy = true
        this.failed = false
        const options = this.options
        const roots = options.roots
          .filter((p) => !changes || changes.has(key(p)))
          .map((p) => ({
            path: p,
            system: defaults.slice(2).map(key).includes(key(p)),
            groups: changes ? [...changes.get(key(p))!] : undefined
          }))
        if (!options.enabled) {
          this.inventory = { rows: [], store: [], issues: [], roots: [], checked: Date.now() }
        } else {
          // No shell interpolation, candidate names stay on stdin. Never run a discovered file.
          const script = path.join(
            app.isPackaged
              ? path.join(process.resourcesPath, 'app.asar.unpacked')
              : app.getAppPath(),
            'resources',
            'windows-portable-apps.ps1'
          )
          // Probe the running index on full scans, coalesced changes and low-frequency sweeps.
          let indexed: ReturnType<typeof indexedCandidates> | undefined
          // Keep user selections independent of Everything availability and its candidate budget.
          const isolatedRoot = retry && !!changes?.size
          const manual =
            isolatedRoot || storeOnly
              ? []
              : indexedCandidates([], options.roots, options.accepted).map((e) => ({
                  ...e,
                  manual: true
                }))
          if (
            !storeOnly &&
            !isolatedRoot &&
            (retry || !changes || Date.now() - this.lastIndexScan >= 60000)
          ) {
            this.lastIndexScan = Date.now()
            try {
              const endpoint = await loadEverythingEndpoint()
              if (endpoint) {
                const result = await queryEverything(
                  endpoint,
                  {
                    search:
                      'ext:exe !"\\Windows\\" !"\\AppData\\" !"\\Program Files\\" !"\\Program Files (x86)\\" !"\\node_modules\\" !"\\ProgramData\\" !"\\Downloads\\" !"\\.local-work\\"',
                    count: 8192,
                    recentFirst: true,
                    namesOnly: true
                  },
                  undefined,
                  3000
                )
                // Bound each turn of the UI process while filtering a large executable index.
                const found = new Map<string, { path: string; external: boolean }>()
                for (
                  let offset = 0;
                  offset < Math.max(1, result.items.length) && found.size < 160;
                  offset += 256
                ) {
                  if (generation !== this.generation || !this.active) return
                  const batch = result.items.slice(offset, offset + 256)
                  for (const entry of indexedCandidates(batch, options.roots, [])) {
                    found.set(key(entry.path), entry)
                    if (found.size >= 160) break
                  }
                  await new Promise<void>((resolve) => setImmediate(resolve))
                }
                indexed = [...found.values()]
              }
            } catch {
              /* A missing optional index must not affect ordinary discovery. */
            }
          }
          if (indexed && manual.length) {
            const explicit = new Set(manual.map((item) => key(item.path)))
            indexed = indexed.filter((item) => !explicit.has(key(item.path)))
          }
          if (periodic && !indexed && !manual.length && !roots.length) return
          const signature = indexed ? sweepKey([...manual, ...indexed]) : ''
          if (
            periodic &&
            !roots.length &&
            signature &&
            signature === this.lastProbe &&
            Date.now() - this.probeAt < 1800000
          )
            return
          const cmd = run(
            path.join(
              process.env.SystemRoot || 'C:\\Windows',
              'System32',
              'WindowsPowerShell',
              'v1.0',
              'powershell.exe'
            ),
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
            { windowsHide: true, encoding: 'utf8', timeout: 90000, maxBuffer: 6 * 1024 * 1024 }
          )
          cmd.child.stdin?.on('error', () => {})
          cmd.child.stdin?.end(
            JSON.stringify({
              roots,
              indexed: [...manual, ...(indexed || [])],
              store: !changes || storeOnly,
              known: this.known?.()
                .filter((a) => a.path.startsWith('uwp:'))
                .map((a) => a.path.slice(4))
            })
          )
          const result = JSON.parse(
            (
              await cmd.catch((error: NodeJS.ErrnoException & { killed?: boolean }) => {
                if (!retry && !periodic && (error.killed || error.code === 'ETIMEDOUT'))
                  this.retryTimeout(generation)
                throw error
              })
            ).stdout
          )
          if (!this.active || generation !== this.generation) return
          if (!changes && !result.issues?.length) this.cancelTimeoutRetry()
          const done: string[] = result.done
          this.observe(done)
          if (indexed) done.push(indexSource)
          if (signature && !result.issues?.length) {
            this.lastProbe = signature
            this.probeAt = Date.now()
          }
          const before = this.inventory
          // On an unavailable index, replace only manual rows. Preserve other external discoveries.
          const manualKeys = new Set(manual.map((e) => key(e.path)))
          const replaceManual = !indexed && manual.length > 0
          const refreshed = replaceManual
            ? result.rows.filter((e: { root: string }) => e.root === indexSource)
            : []
          const retained = replaceManual
            ? before.rows.filter((e) => e.root !== indexSource || !manualKeys.has(key(e.path)))
            : before.rows
          this.inventory = {
            rows: reconcile(
              [...retained, ...refreshed],
              result.rows,
              done,
              changes || new Map()
            ).filter((e) => e.root === indexSource || options.roots.includes(e.root)),
            store:
              (!changes || storeOnly) && Array.isArray(result.store) ? result.store : before.store,
            roots: options.roots,
            issues: [
              ...new Set([
                ...before.issues.filter((x) => options.roots.includes(x) && !done.includes(x)),
                ...result.issues
              ])
            ],
            checked: Date.now()
          }
          if (!storeOnly && !isolatedRoot) {
            const snapshot = {
              ...options,
              accepted: [...options.accepted],
              appearance: { ...options.appearance }
            }
            const budget = { left: 256 * 1024 * 1024 }
            await repairMoves(
              snapshot,
              this.inventory.rows,
              async (file) => {
                try {
                  const s = await stat(file, { bigint: true })
                  return s.isFile() && s.ino !== 0n ? [s.dev, s.ino, s.birthtimeNs].join(':') : null
                } catch (err) {
                  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return null
                  // A disconnected source is not an uninstall.
                  return (await stat(path.win32.parse(file).root).catch(() => null)) ? '' : null
                }
              },
              (file, id, prior) => moveProof(file, id, prior, budget)
            )
            if (!this.active || generation !== this.generation) return
            Object.assign(options, snapshot)
          }
          const observed = done.map(key)
          if (Array.isArray(result.store) && (!changes || storeOnly)) observed.push('store')
          this.baseline = observed.filter((r) => !this.observed.includes(r))
          this.observed = [...new Set([...this.observed, ...observed])]
        }
        await this.refresh?.()
        this.baseline = []
        this.save?.({ ...options, observed: this.observed })
      })
      .catch(() => {
        this.failed = true
      })
      .finally(() => {
        this.busy = false
      })
    return this.running
  }
  /**
   * Overlay supplemental routes after authoritative native and store scans.
   * @param current Standard sources.
   * @param prior Last published catalog.
   * @param local Explicit user shortcuts.
   * @returns Merged routes without overwriting canonical registered apps.
   */
  merge(current: Command[], prior: Command[], local: Command[]): Command[] {
    if (!this.active) return current
    const base = current.filter((x) => !('portableRoot' in x))
    const existing = [...base, ...local]
    const previous = prior.filter((x) => 'portableRoot' in x)
    if (!this.inventory.checked) {
      const paths = new Set(existing.map((x) => key(x.targetPath || x.path)))
      return [...base, ...previous.filter((x) => !paths.has(key(x.targetPath || x.path)))]
    }
    const { added, pending } = selectApps(
      existing,
      this.inventory,
      this.options,
      prior,
      toZToolsIconUrl,
      this.baseline
    )
    this.pending = pending
    // Preserve unavailable sources until a successful enumeration proves removal.
    const offline = previous.filter(
      (x) =>
        this.options.enabled &&
        this.inventory.issues.includes(String(x.portableRoot)) &&
        !existing.some((a) => key(a.targetPath || a.path) === key(x.targetPath || x.path))
    )
    return [...base, ...added, ...offline]
  }
  /**
   * Promote one local executable using the same verified worker and user-managed allow list.
   * @param file Path selected in the file results.
   * @returns A row notice after publication, never launches the program.
   */
  async addApplication(file: unknown): Promise<string> {
    if (!this.active || !this.options.enabled) return '请先开启应用自动发现'
    if (!manualExecutable(file)) return '请选择本机应用程序'
    const id = key(file)
    if (this.known?.().some((a) => key(a.targetPath || a.path) === id)) return '已在应用列表中'
    if (this.options.accepted.length >= 1000 && !this.options.accepted.map(key).includes(id))
      return '已加入列表已满'
    if (this.importing) return '正在收录，请稍后再试'
    this.importing = true
    try {
      const next = {
        ...this.options,
        accepted: [file, ...this.options.accepted.filter((p) => key(p) !== id)],
        ignored: this.options.ignored.filter((p) => key(p) !== id)
      }
      const old = this.options
      const generation = this.generation
      await this.running
      if (generation !== this.generation) return '配置已变化，请重试'
      this.options = next
      await this.scan(new Map())
      if (this.options !== next) return '配置已变化，请重试'
      if (this.failed || !this.inventory.rows.some((e) => key(e.path) === id)) {
        this.options = old
        this.save?.({ ...old, observed: this.observed })
        return '未能验证此程序，请检查文件和磁盘'
      }
      return '已添加为应用'
    } finally {
      this.importing = false
    }
  }
  private importing = false
  /**
   * Read or apply a settings draft from the privileged settings view.
   * @param draft Optional new settings. Review actions can only promote enumerated paths.
   * @returns Current machine-specific settings, choices and scan status.
   */
  async configure(draft?: Partial<Options>) {
    if (draft && this.active) {
      const next = settings({ ...draft, tracked: this.options.tracked }, defaults)
      if (next.roots.length !== draft.roots?.length) throw new Error('请选择本地应用子目录')
      clearTimeout(this.startup)
      this.cancelTimeoutRetry()
      this.generation++
      clearTimeout(this.timer)
      for (const w of this.watchers.values()) w.close()
      this.watchers.clear()
      this.changed.clear()
      this.observed = this.observed.filter(
        (r) => next.enabled && (next.roots.map(key).includes(r) || r === 'store')
      )
      this.options = next
      this.save?.({ ...next, observed: this.observed })
      await this.scan()
    }
    return {
      options: this.options,
      choices: this.pending,
      checked: this.inventory.checked,
      issues: this.inventory.issues,
      busy: this.busy,
      failed: this.failed,
      active: this.active
    }
  }
}
export const portableDiscovery = new PortableDiscovery()
