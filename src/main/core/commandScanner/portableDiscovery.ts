import { loadEverythingEndpoint, queryEverything } from '../fileSearch/everythingClient'
import { app } from 'electron'
import { stat } from 'node:fs/promises'
import { watch, type FSWatcher } from 'node:fs'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { toZToolsIconUrl } from '../../common/iconUtils'
import { isBackgroundTest } from '../backgroundTestMode'
import {
  key,
  indexedCandidates,
  indexSource,
  settings,
  reconcile,
  selectApps,
  previousPresence,
  type Options,
  type Inventory,
  type Choice
} from './portableSelection'
import type { Command } from './types'

export const configKey = 'portable-discovery-v1'
const run = promisify(execFile)
const defaults = [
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
  if (!/\.(exe|cmd|bat|lnk)$/i.test(relative) && !(event === 'rename' && parts.length === 1))
    return ''
  return parts[0].toLowerCase()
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
  private startup?: NodeJS.Timeout
  private running: Promise<void> = Promise.resolve()
  private generation = 0
  private active = false
  private refresh?: () => Promise<void>
  private known?: () => Command[]
  private save?: (options: Options & { observed: string[] }) => void
  private observed: string[] = []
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
    clearTimeout(this.startup)
    this.active = false
    this.generation++
    clearTimeout(this.timer)
    this.changed.clear()
    for (const w of this.watchers.values()) w.close()
    this.watchers.clear()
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
   * @param storeOnly Recheck packaged routes only.
   * @returns Resolves even if a drive is unavailable.
   */
  private scan(changes?: Map<string, Set<string>>, storeOnly = false): Promise<void> {
    const generation = this.generation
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
            system: defaults.slice(1).map(key).includes(key(p)),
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
          // Use the running index on full scans and throttle directory notifications. No polling.
          let indexed: ReturnType<typeof indexedCandidates> | undefined
          if (!storeOnly && (!changes || Date.now() - this.lastIndexScan >= 60000)) {
            this.lastIndexScan = Date.now()
            try {
              const endpoint = await loadEverythingEndpoint()
              if (endpoint) {
                const result = await queryEverything(
                  endpoint,
                  {
                    search:
                      'ext:exe !"\\Windows\\" !"\\AppData\\" !"\\Program Files\\" !"\\Program Files (x86)\\" !"\\node_modules\\" !"\\ProgramData\\" !"\\Downloads\\" !"\\.local-work\\"',
                    count: 4096,
                    recentFirst: false,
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
                  for (const entry of indexedCandidates(
                    batch,
                    options.roots,
                    offset === 0 ? options.accepted : []
                  )) {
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
              indexed,
              store: !changes || storeOnly,
              known: this.known?.()
                .filter((a) => a.path.startsWith('uwp:'))
                .map((a) => a.path.slice(4))
            })
          )
          const result = JSON.parse((await cmd).stdout)
          if (!this.active || generation !== this.generation) return
          const done: string[] = result.done
          this.observe(done)
          if (indexed) done.push(indexSource)
          const before = this.inventory
          this.inventory = {
            rows: reconcile(before.rows, result.rows, done, changes || new Map()).filter(
              (e) => e.root === indexSource || options.roots.includes(e.root)
            ),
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
   * Read or apply a settings draft from the privileged settings view.
   * @param draft Optional new settings. Review actions can only promote enumerated paths.
   * @returns Current machine-specific settings, choices and scan status.
   */
  async configure(draft?: Partial<Options>) {
    if (draft && this.active) {
      const next = settings(draft, defaults)
      if (next.roots.length !== draft.roots?.length) throw new Error('请选择本地应用子目录')
      clearTimeout(this.startup)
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
