import fs from 'node:fs/promises'
import { loadSnapshot, saveSnapshot, type SnapshotOptions } from './nameSnapshot'
import {
  buildEverythingQueries,
  fileCategory,
  hasChinese,
  prepareFileName,
  type PreparedFileName,
  isExcludedPath,
  isFuzzyScore,
  MATCH_SCORE,
  normalizeFileSearchViewState,
  parseFileQuery,
  scoreFileName,
  sortFileResults,
  type FileSearchItem,
  type FileSearchRequest,
  type FileSearchResponse
} from '@shared/fileSearch'
import {
  loadEverythingEndpoint,
  queryEverything,
  startEverythingInBackground,
  type EverythingEndpoint,
  type EverythingRawItem
} from './everythingClient'
import { normalizeHiddenPaths, searchPathKey } from '@shared/searchHiddenPaths'

/** Chinese-named items are re-read from the index at most this often. */
const NAME_INDEX_MAX_AGE_MS = 45 * 60 * 1000
/** An empty index (Everything still loading) is retried sooner. */
const EMPTY_INDEX_RETRY_MS = 30 * 1000
const NAME_INDEX_LIMIT = 300_000
const UNAVAILABLE_MESSAGE =
  '没有连接到 Everything。请确认 Everything 已安装并在运行，且已打开只限本机的查询口。'

/**
 * Join a parent folder and a name the way Windows shows them.
 * @param dir Parent folder path.
 * @param name File or folder name.
 * @returns Full path.
 */
function joinPath(dir: string, name: string): string {
  return dir ? (dir.endsWith('\\') ? dir + name : dir + '\\' + name) : name
}

/**
 * Disk file search backed by a local Everything instance, plus an in-memory list of
 * Chinese-named items used for pinyin, inserted-character and wrong-character matching.
 */
export class FileSearchEngine {
  private nameIndex = new Map<string, EverythingRawItem & { prepared: PreparedFileName }>()
  private lastDeltaAt = 0
  private queuedParents: string[] = []
  private snapshotChecked = false
  private retryAfter = 0
  private readonly recent = new Map<
    string,
    { at: number; result: Awaited<ReturnType<typeof queryEverything>> }
  >()
  private recentEndpoint?: EverythingEndpoint
  private recentView = ''
  private removedPaths = new Set<string>()
  private lastVisibleCheck = 0
  private nameIndexBuiltAt = 0
  private nameIndexBuilding: Promise<void> | null = null
  private readonly channels = new Map<string, AbortController>()
  /** Time of the last successful answer; a recent one skips the connection probe. */
  private lastAnswerAt = 0

  /**
   * Keep cache ownership inside the worker; fixtures default to memory only.
   * @param cache Optional OS-protected snapshot location.
   * @returns Lazy search engine with no timers.
   */
  constructor(private readonly cache?: SnapshotOptions) {}

  /**
   * Reuse successful, identical requests across the two UI phases for less than a second.
   * @param endpoint Local query endpoint.
   * @param query Fully rendered expression including limits and ordering.
   * @param view Active search surface, matching mode, filters and ordering.
   * @param signal Channel cancellation signal.
   * @returns Raw candidates, before per-request filtering or ranking.
   * @throws When Everything cannot answer or the request is cancelled.
   */
  private async candidates(
    endpoint: EverythingEndpoint,
    query: Parameters<typeof queryEverything>[1],
    view: string,
    signal: AbortSignal
  ): Promise<Awaited<ReturnType<typeof queryEverything>>> {
    // A change of view is an explicit request to refresh, even if its raw expression is identical.
    if (this.recentEndpoint !== endpoint || this.recentView !== view) {
      this.recentView = view
      this.recent.clear()
      this.recentEndpoint = endpoint
    }
    const key = JSON.stringify([query.search, query.count, query.recentFirst])
    const now = Date.now()
    for (const [id, entry] of this.recent) if (now - entry.at >= 750) this.recent.delete(id)
    const hit = this.recent.get(key)
    if (hit) return hit.result
    const result = await queryEverything(endpoint, query, signal)
    // Cache only small candidates. Large index snapshots have a separate lifecycle.
    if (
      !signal.aborted &&
      endpoint === this.recentEndpoint &&
      view === this.recentView &&
      result.items.length <= 512
    ) {
      if (this.recent.size >= 12) this.recent.delete(this.recent.keys().next().value!)
      this.recent.set(key, { at: Date.now(), result })
    }
    return result
  }

  /**
   * Search files and folders by name.
   * @param input Untrusted request from the renderer.
   * @returns Ranked items, or why the search could not run. Never throws.
   */
  public async search(input: unknown): Promise<FileSearchResponse> {
    const request = this.normalizeRequest(input)
    const hiddenPaths = new Set((request.hiddenPaths || []).map(searchPathKey))
    // Even an empty or invalid replacement makes the previous query on this channel obsolete.
    const channel = request.channel || 'default'
    this.channels.get(channel)?.abort()
    const parsed = parseFileQuery(request.query)
    if (parsed.kind === 'empty') return { status: 'ok', items: [], total: 0 }
    if (parsed.kind === 'invalid')
      return { status: 'invalid', items: [], total: 0, message: parsed.message }

    // Track this request so a newer input can stop its outstanding index queries.
    const controller = new AbortController()
    this.channels.set(channel, controller)
    try {
      const endpoint = await this.connect(controller.signal)
      if (controller.signal.aborted) return { status: 'cancelled', items: [], total: 0 }
      if (!endpoint)
        return { status: 'unavailable', items: [], total: 0, message: UNAVAILABLE_MESSAGE }

      const fuzzy =
        request.phase !== 'literal' && request.mode === 'fuzzy' && parsed.kind === 'terms'
      const queries = buildEverythingQueries(
        parsed,
        request.phase === 'literal' ? { ...request, deep: false } : request
      )
      const view = JSON.stringify([
        channel,
        request.mode,
        request.types,
        request.sort,
        request.direction
      ])
      // The literal query is mandatory; the helper tiers may fail without failing the search.
      const [results] = await Promise.all([
        Promise.all(
          queries.map((query) =>
            this.candidates(
              endpoint,
              { ...query, count: query.count + hiddenPaths.size },
              view,
              controller.signal
            ).catch((error) => {
              if (query.id === 'contains' || query.id === 'regex') throw error
              return { total: 0, items: [] }
            })
          )
        ),
        fuzzy ? this.refreshIndex(endpoint).catch(() => {}) : Promise.resolve()
      ])
      if (controller.signal.aborted) return { status: 'cancelled', items: [], total: 0 }
      this.lastAnswerAt = Date.now()

      const terms = parsed.kind === 'terms' ? parsed.terms : []
      const found = new Map<string, FileSearchItem>()
      const hiddenLiteralMatches = new Set<string>()
      /**
       * Score and keep one candidate unless it is excluded or already present.
       * @param raw Item returned by the index.
       * @param literal Whether the index matched it literally (kept even if rescoring disagrees).
       * @returns No return value.
       */
      const add = (
        raw: EverythingRawItem & { prepared?: PreparedFileName },
        literal: boolean,
        indexedKey?: string
      ): void => {
        const fullPath = joinPath(raw.dir, raw.name)
        const key = indexedKey ?? fullPath.toLowerCase()
        if (hiddenPaths.size && hiddenPaths.has(searchPathKey(fullPath))) {
          if (literal) hiddenLiteralMatches.add(key)
          return
        }
        if (
          found.has(key) ||
          this.removedPaths.has(key) ||
          isExcludedPath(fullPath, request.excludes) ||
          (request.unavailableRoots || []).some((root) => key.startsWith(root.toLowerCase()))
        )
          return
        const candidate = { name: raw.name, path: fullPath, isFolder: raw.isFolder }
        const score =
          parsed.kind === 'regex'
            ? MATCH_SCORE.contains * 1000
            : (scoreFileName(candidate, terms, fuzzy, raw.prepared) ??
              (literal ? MATCH_SCORE.contains * 1000 + 999 : null))
        if (score === null) return
        found.set(key, {
          ...candidate,
          dir: raw.dir,
          size: raw.size,
          modified: raw.modified,
          score
        })
      }
      // Learn newly seen names with preserved timestamps from explicit results.
      // Bound preparation per query and leave the independent delta clock untouched.
      let learned = 0
      queries.forEach((query, index) => {
        const literal = query.id !== 'gap' && query.id !== 'typo'
        for (const raw of results[index].items) {
          add(raw, literal)
          if (
            !literal ||
            !this.nameIndexBuiltAt ||
            this.nameIndexBuilding ||
            learned >= 128 ||
            this.nameIndex.size >= NAME_INDEX_LIMIT ||
            !hasChinese(raw.name)
          )
            continue
          const path = joinPath(raw.dir, raw.name)
          const id = path.toLowerCase()
          if (!found.has(id) || this.nameIndex.has(id)) continue
          this.nameIndex.set(id, {
            ...raw,
            prepared: prepareFileName({ name: raw.name, path, isFolder: raw.isFolder })
          })
          learned++
        }
      })
      if (fuzzy) {
        // Pinyin, inserted and wrong characters for Chinese names are matched in memory.
        let scanned = 0
        for (const [indexedKey, raw] of this.nameIndex) {
          if (++scanned % 512 === 0) {
            await new Promise<void>((resolve) => setImmediate(resolve))
            if (controller.signal.aborted) return { status: 'cancelled', items: [], total: 0 }
          }
          if (request.types.length) {
            const category = fileCategory(raw.name, raw.isFolder)
            if (category === 'other' || !request.types.includes(category)) continue
          }
          add(raw, false, indexedKey)
        }
      }

      const items = [...found.values()]
      const literalTotal = Math.max(
        (results[queries.findIndex((query) => query.id === 'contains' || query.id === 'regex')]
          ?.total ?? 0) - hiddenLiteralMatches.size,
        items.filter((item) => !isFuzzyScore(item.score)).length
      )
      /** Reapply the same ordering after removing stale entries.
       * @returns Current visible results.
       */
      const rank = () =>
        sortFileResults(items, request.sort, request.history, request.direction, request.limit)
      let visible = rank()
      // A whole directory may have disappeared without an indexed change to any child.
      // Reconcile just the first visible pinyin hits, once per minute at most, never by stat.
      const now = Date.now()
      if (fuzzy && now - this.nameIndexBuiltAt >= 60000 && now - this.lastVisibleCheck >= 60000) {
        const paths = visible
          .filter(
            (item) =>
              isFuzzyScore(item.score) && item.path.length <= 180 && !/["|\r\n]/.test(item.path)
          )
          .slice(0, 12)
          .map((item) => item.path)
        if (paths.length) {
          this.lastVisibleCheck = now
          const checked = await queryEverything(
            endpoint,
            {
              search: 'filelist:"' + paths.join('|') + '"',
              count: paths.length,
              recentFirst: false,
              namesOnly: true
            },
            controller.signal,
            750
          ).catch(() => null)
          if (controller.signal.aborted) return { status: 'cancelled', items: [], total: 0 }
          if (checked && checked.total === checked.items.length) {
            const alive = new Set(
              checked.items.map((item) => joinPath(item.dir, item.name).toLowerCase())
            )
            for (const path of paths) {
              const id = path.toLowerCase()
              if (alive.has(id)) continue
              this.nameIndex.delete(id)
              const index = items.findIndex((item) => item.path === path)
              if (index >= 0) items.splice(index, 1)
            }
            visible = rank()
          }
        }
      }
      return {
        status: 'ok',
        items: visible,
        total: literalTotal + items.filter((item) => isFuzzyScore(item.score)).length
      }
    } catch {
      if (controller.signal.aborted) return { status: 'cancelled', items: [], total: 0 }
      // Probe (and if needed start Everything) again on the next search.
      this.lastAnswerAt = 0
      return { status: 'unavailable', items: [], total: 0, message: UNAVAILABLE_MESSAGE }
    } finally {
      if (this.channels.get(channel) === controller) this.channels.delete(channel)
    }
  }

  /**
   * Start Everything if needed and load the Chinese name list ahead of the first search.
   * @returns Completes when the warm-up finished or was skipped. Never throws.
   */
  public async warmUp(): Promise<void> {
    try {
      const endpoint = await this.connect()
      if (endpoint) await this.refreshIndex(endpoint)
    } catch {
      // Warm-up is best effort; the first real search reports problems to the user.
    }
  }

  /**
   * Coerce an IPC payload into a bounded request.
   * @param input Untrusted payload.
   * @returns Request with validated mode, filters, limit and exclusions.
   */
  private normalizeRequest(input: unknown): FileSearchRequest {
    const data = (input && typeof input === 'object' ? input : {}) as Partial<FileSearchRequest>
    const limit = Number(data.limit)
    return {
      ...normalizeFileSearchViewState(data),
      query: typeof data.query === 'string' ? data.query.slice(0, 512) : '',
      limit: Number.isFinite(limit) ? Math.min(Math.max(Math.floor(limit), 1), 500) : 50,
      deep: data.deep === true,
      phase: data.phase === 'literal' ? 'literal' : 'fuzzy',
      history: data.history,
      hiddenPaths: normalizeHiddenPaths(data.hiddenPaths),
      unavailableRoots: data.unavailableRoots,
      channel: typeof data.channel === 'string' ? data.channel.slice(0, 32) : undefined,
      excludes: Array.isArray(data.excludes)
        ? data.excludes
            .filter((entry): entry is string => typeof entry === 'string')
            .map((entry) => entry.replace(/"/g, '').trim())
            .filter(Boolean)
            .slice(0, 100)
        : []
    }
  }

  /**
   * Resolve the endpoint and make sure Everything answers, starting it once when it is not running.
   * @param signal Cancels the wait.
   * @returns Working endpoint, or null when Everything is not set up or cannot be reached.
   */
  private async connect(signal?: AbortSignal): Promise<EverythingEndpoint | null> {
    const endpoint = await loadEverythingEndpoint()
    if (!endpoint) return null
    if (Date.now() - this.lastAnswerAt < 15_000) return endpoint
    const probe = { search: 'wfn:"ztools-connection-probe"', count: 1, recentFirst: false }
    try {
      await queryEverything(endpoint, probe, signal, 3000)
      this.lastAnswerAt = Date.now()
      return endpoint
    } catch (error) {
      // Only a refused connection means "not running"; wrong credentials must not launch anything.
      if ((error as NodeJS.ErrnoException)?.code !== 'ECONNREFUSED') return null
      if (!startEverythingInBackground()) return null
    }
    for (let attempt = 0; attempt < 10 && !signal?.aborted; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      try {
        await queryEverything(endpoint, probe, signal, 3000)
        this.lastAnswerAt = Date.now()
        return endpoint
      } catch {
        // Keep waiting while Everything starts up.
      }
    }
    return null
  }

  /**
   * Check a bounded list against the index without touching individual files or waking their disks.
   * @param paths Full indexed paths to verify.
   * @returns Existing paths, or null when index availability is uncertain.
   */
  public async existingPaths(paths: string[]): Promise<string[] | null> {
    try {
      const endpoint = await this.connect()
      if (!endpoint) return null
      const safe = [
        ...new Set(
          paths.filter(
            (value) => typeof value === 'string' && value.length < 4096 && !/["|\r\n]/.test(value)
          )
        )
      ].slice(0, 500)
      const found: string[] = []
      for (let offset = 0; offset < safe.length; offset += 40) {
        const batch = safe.slice(offset, offset + 40)
        const result = await queryEverything(endpoint, {
          search: `filelist:"${batch.join('|')}"`,
          count: batch.length,
          recentFirst: false
        })
        found.push(...result.items.map((item) => joinPath(item.dir, item.name)))
      }
      return found
    } catch {
      return null
    }
  }

  /**
   * Remove a failed-open path immediately until the next complete index rebuild.
   * @param filePath Full stale path supplied by the trusted host.
   * @returns No return value.
   */
  public removePath(filePath: string): void {
    const key = filePath.toLowerCase()
    this.nameIndex.delete(key)
    this.removedPaths.add(key)
    this.recent.clear()
    if (this.cache) void fs.unlink(this.cache.file).catch(() => {})
  }

  /**
   * Release transient results and cancel outstanding queries when the worker shuts down.
   * @returns No return value.
   */
  public dispose(): void {
    this.recent.clear()
    for (const controller of this.channels.values()) controller.abort()
    this.channels.clear()
  }

  /**
   * Refresh in-worker metadata by modification/creation time, replacing stale lists only on demand.
   * @param endpoint Authenticated loopback endpoint.
   * @param forceFull Whether to bypass the normal full-refresh interval.
   * @param now Timestamp used for overlap and testable refresh scheduling.
   * @returns Resolves after refresh; failed snapshots never erase the old index.
   * @throws If a requested snapshot fails or is truncated.
   */
  public async refreshIndex(
    endpoint: EverythingEndpoint,
    forceFull = false,
    now = Date.now()
  ): Promise<void> {
    if (this.nameIndexBuilding) return this.nameIndexBuilding
    if (!forceFull && now < this.retryAfter) return
    this.nameIndexBuilding = this.updateIndex(endpoint, forceFull, now)
      .catch((error) => {
        // A broken endpoint must not trigger a full retry on every keystroke.
        this.retryAfter = now + 10_000
        throw error
      })
      .finally(() => {
        this.nameIndexBuilding = null
      })
    return this.nameIndexBuilding
  }

  /**
   * Refresh only on demand. Restore a fresh snapshot once and catch up before scoring.
   * @param endpoint Local Everything server.
   * @param forceFull Ignore both disk and memory snapshots.
   * @param now Request timestamp in milliseconds.
   * @returns Completion of any required work.
   * @throws When a response fails or is incomplete; the last good index remains usable.
   */
  private async updateIndex(
    endpoint: EverythingEndpoint,
    forceFull: boolean,
    now: number
  ): Promise<void> {
    if (!this.snapshotChecked) {
      this.snapshotChecked = true
      const saved = !forceFull && this.cache ? await loadSnapshot(this.cache) : undefined
      if (
        saved &&
        saved.port === endpoint.port &&
        Number.isFinite(saved.built) &&
        saved.built <= now &&
        now - saved.built < NAME_INDEX_MAX_AGE_MS &&
        Array.isArray(saved.items) &&
        saved.items.length <= NAME_INDEX_LIMIT
      ) {
        await this.mergeNames(saved.items, true, saved.built)
      }
    }
    const full =
      forceFull ||
      !this.nameIndexBuiltAt ||
      now < this.lastDeltaAt ||
      now - this.nameIndexBuiltAt >= NAME_INDEX_MAX_AGE_MS
    if (
      !full &&
      now >= this.lastDeltaAt &&
      now - this.lastDeltaAt < (this.nameIndex.size ? 60_000 : EMPTY_INDEX_RETRY_MS)
    )
      return
    const timestamp = new Date((this.lastDeltaAt || now) - 120_000)
    // Everything dates without a timezone use local time. Preserve a two-minute overlap.
    const localDate = new Date(timestamp.getTime() - timestamp.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 19)
    // Unindexed dc: may trigger physical file metadata reads; never use it without explicit index support.
    const delta = endpoint.dateCreatedIndexed
      ? `<dm:${localDate}..|dc:${localDate}..>`
      : `dm:${localDate}..`
    // Typical changesets are tiny. Restrict by indexed date, then filter names in this worker.
    const chinese = 'regex:[㐀-鿿]'
    /**
     * Limit responses without changing Everything or touching physical file metadata.
     * @param search Index-only expression.
     * @param count Maximum returned rows.
     * @returns Candidate rows and untruncated total.
     * @throws If the local endpoint cannot answer.
     */
    const fetch = (search: string, count: number) =>
      queryEverything(endpoint, { search, count, recentFirst: false }, undefined, 30_000)
    let result = full ? await fetch(chinese, NAME_INDEX_LIMIT) : await fetch(delta, 8192)
    if (!full && result.total > result.items.length) {
      // Bound traffic after a large tree change without dropping a partial interval.
      result = await fetch(delta + ' <folder:|' + chinese + '>', NAME_INDEX_LIMIT)
    }
    if (result.total > result.items.length) throw new Error('Chinese index response truncated')
    // Directory mtime changes even for a moved file that kept both of its original dates.
    // Batch immediate children only; a truncated or failed response never authorizes pruning.
    if (!full) {
      const dirs = new Set<string>()
      const batches: Set<string>[] = []
      let batch = new Set<string>()
      let budget = 3000
      const parents = result.items
        .filter((item) => item.isFolder)
        .map((item) => joinPath(item.dir, item.name).toLowerCase())
      for (const dir of [...this.queuedParents, ...parents]) {
        if (
          !/^[a-z]:\\/.test(dir) ||
          /["|<>\r\n]/.test(dir) ||
          /\\(?:windows|node_modules|appdata|\.git|programdata|\$recycle\.bin)(?:\\|$)/i.test(
            dir
          ) ||
          dirs.has(dir)
        )
          continue
        if (dir.length * 3 + 12 > budget || batch.size === 32) {
          batches.push(batch)
          batch = new Set()
          budget = 3000
        }
        batch.add(dir)
        dirs.add(dir)
        budget -= dir.length * 3 + 12
      }
      if (batch.size) batches.push(batch)
      // Carry surplus directories into subsequent on-demand refreshes without a full disk query.
      const remaining = batches
        .splice(4)
        .flatMap((group) => [...group])
        .slice(0, 8192)
      if (batches.length) {
        const children: { items: EverythingRawItem[] } = { items: [] }
        const verified = new Set<string>()
        // Redistribute the old four-page retry budget to accommodate uneven folders.
        let remainingRows = 4 * 32768
        for (const group of batches) {
          const query =
            '<' + [...group].map((dir) => 'parent:"' + dir + '"').join('|') + '> ' + chinese
          let response = await fetch(query, 4096)
          // A large move can fill one page even when the other parents are small.
          // Retry only this indexed batch, once. Never prune using an incomplete list.
          if (response.total > response.items.length && response.total <= remainingRows) {
            remainingRows -= response.total
            response = await fetch(query, response.total)
          }
          if (
            response.total !== response.items.length ||
            !response.items.every((child) => group.has(child.dir.toLowerCase()))
          )
            continue
          // Large responses exceed V8's argument limit when spread into push.
          for (const item of response.items) children.items.push(item)
          for (const dir of group) verified.add(dir)
        }
        if (verified.size) {
          result.items = result.items
            .filter((item) => !verified.has(item.dir.toLowerCase()))
            .concat(children.items)
          const present = new Set(
            children.items.map((child) => joinPath(child.dir, child.name).toLowerCase())
          )
          for (const [key, value] of this.nameIndex)
            if (verified.has(value.dir.toLowerCase()) && !present.has(key))
              this.nameIndex.delete(key)
          for (const child of children.items)
            this.removedPaths.delete(joinPath(child.dir, child.name).toLowerCase())
          this.recent.clear()
        }
      }
      this.queuedParents = remaining
    } else this.queuedParents = []
    await this.mergeNames(result.items, full, now)
    if (full && this.cache && result.items.length && !this.removedPaths.size) {
      await saveSnapshot(this.cache, { port: endpoint.port, built: now, items: result.items })
    }
  }

  /**
   * Prepare pinyin in bounded batches and publish complete snapshots atomically.
   * @param items Indexed file metadata.
   * @param full Replace instead of extending the last list.
   * @param now Successful snapshot timestamp.
   * @returns Resolves once the worker can score the refreshed names.
   */
  private async mergeNames(items: EverythingRawItem[], full: boolean, now: number): Promise<void> {
    const next = full
      ? new Map<string, EverythingRawItem & { prepared: PreparedFileName }>()
      : this.nameIndex
    let preparedCount = 0
    for (const item of items) {
      if (!hasChinese(item.name)) continue
      const key = joinPath(item.dir, item.name).toLowerCase()
      if (!full && this.removedPaths.has(key)) continue
      // Overlapping date windows often return the same large directory twice.
      // Keep the cached readings while updating modification time and size.
      const existing = next.get(key)
      if (
        existing &&
        existing.name === item.name &&
        existing.dir === item.dir &&
        existing.isFolder === item.isFolder
      ) {
        existing.modified = item.modified
        existing.size = item.size
        continue
      }
      next.set(key, {
        ...item,
        prepared: prepareFileName({
          name: item.name,
          path: joinPath(item.dir, item.name),
          isFolder: item.isFolder
        })
      })
      if (++preparedCount % 512 === 0) await new Promise<void>((resolve) => setImmediate(resolve))
    }
    this.nameIndex = next
    if (full) {
      this.nameIndexBuiltAt = now
      this.removedPaths.clear()
    }
    this.lastDeltaAt = now
  }
}
