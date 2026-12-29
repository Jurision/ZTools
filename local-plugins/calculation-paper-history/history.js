/* eslint-disable @typescript-eslint/explicit-function-return-type -- Standalone runtime uses JSDoc. */
;(function (scope) {
  'use strict'
  let active
  /**
   * Preserve only editable original rows, never cached calculation results.
   * @param {Array} rows Original calculator rows.
   * @returns {Array} Portable rows.
   */
  function cleanRows(rows) {
    return rows.map(({ expression, remark }) => ({
      expression: expression || '',
      remark: remark || ''
    }))
  }
  /**
   * Format creation time identically in the sidebar and its search index.
   * @param {number} time Paper creation timestamp.
   * @returns {string} Local date and time.
   */
  function paperDate(time) {
    return new Date(time).toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })
  }
  /**
   * Match history metadata and editable content without changing stored records.
   * @param {object} paper History record.
   * @param {string} query User search text.
   * @param {Array} rows Latest editor rows, or the stored rows for inactive papers.
   * @returns {boolean} Whether the paper contains the query.
   */
  function matchesPaper(paper, query, rows = paper.calcList) {
    const needle = String(query || '')
      .normalize('NFKC')
      .trim()
      .toLowerCase()
    if (!needle) return true
    const date = paperDate(paper.createAt)
    const text = [
      paper.label,
      date,
      date.replaceAll('/', '-'),
      ...rows.flatMap(({ expression, remark }) => [expression, remark])
    ]
      .join('\n')
      .normalize('NFKC')
      .toLowerCase()
    return text.includes(needle)
  }
  const layoutKey = 'history/sidebar-order'
  const daysScope = 'days'
  const pinnedGroup = 'pinned'
  const dayFormat = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })
  const timeFormat = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })

  /**
   * Keep new entries at the front and apply saved order to existing entries.
   * @param {string[]} ids Current identities in creation order.
   * @param {string[]} saved Previously ordered identities, possibly including removed records.
   * @returns {string[]} Current identities in display order.
   */
  function orderedIds(ids, saved) {
    if (!Array.isArray(saved)) return ids
    const current = new Set(ids)
    const ordered = [...new Set(saved)].filter((id) => current.delete(id))
    return [...current, ...ordered]
  }

  /**
   * Group by local creation day, with a separate section for pins from any date.
   * @param {Array} papers Papers in chronological order.
   * @param {object} orders Saved sequences keyed by group.
   * @returns {Map} Ordered group keys and ordered member lists.
   */
  function groupPapers(papers, orders) {
    const groups = new Map()
    for (const paper of papers) {
      const key = paper.pinned ? pinnedGroup : dayFormat.format(paper.createAt)
      if (!groups.has(key)) groups.set(key, new Map())
      groups.get(key).set(paper._id, paper)
    }
    const days = orderedIds(
      [...groups.keys()].filter((key) => key !== pinnedGroup),
      orders[daysScope]
    )
    if (groups.has(pinnedGroup)) days.unshift(pinnedGroup)
    return new Map(
      days.map((key) => {
        const members = groups.get(key)
        return [key, orderedIds([...members.keys()], orders[key]).map((id) => members.get(id))]
      })
    )
  }
  /**
   * Synchronize the original calculator with revision-aware paper storage.
   * @param {object} app Original calculator instance.
   * @param {object} store PaperStore instance.
   * @param {Function} refresh Original row restoration method.
   * @param {Function} notify Save and navigation feedback callback.
   * @param {Function} now Millisecond clock, injectable for isolated deadline tests.
   * @returns {object} History controller.
   */
  function controller(app, store, refresh, notify = () => {}, now = Date.now) {
    let timer
    let restoring = false
    let undoTimer
    let undoDeadline = 0
    let deleted = []
    let layout = store.db.get(layoutKey) || { _id: layoutKey, orders: {} }
    const api = {
      app,
      store,
      query: '',
      sync() {
        if (restoring || store.dirty.size) return false
        const current = store.current()
        if (
          !current ||
          JSON.stringify(cleanRows(app.state.calcList)) !==
            JSON.stringify(cleanRows(current.calcList))
        )
          return false
        const fresh = new scope.PaperCore.PaperStore(store.db)
        const latest = fresh.papers.filter((p) => p._rev)
        const next = latest.find((p) => p._id === current._id)
        const changed = current._rev && current._rev !== next?._rev
        layout = store.db.get(layoutKey) || { _id: layoutKey, orders: {} }
        store.papers = current._rev ? latest : [current, ...latest]
        if (current._rev && !next) {
          if (latest.length) store.select(latest[0]._id)
          else store.create()
        }
        if (changed) api.restore()
        else notify('已同步')
        return true
      },
      /**
       * Read the saved visibility, with older layouts expanded by default.
       * @returns {boolean} Whether history is collapsed.
       */
      get sidebarHidden() {
        return layout.sidebarHidden === true
      },
      /**
       * Save the sidebar preference alongside the latest drag order.
       * @param {boolean} hidden Whether the editor uses the full window width.
       * @returns {boolean} Whether the preference was saved.
       */
      setSidebarHidden(hidden) {
        try {
          // Merge with the latest layout so another window's sorting survives this toggle.
          const doc = { ...(store.db.get(layoutKey) || { _id: layoutKey }), sidebarHidden: hidden }
          const saved = store.db.put(doc)
          if (!saved?.ok || !saved.rev) throw new Error('layout')
          layout = { ...doc, _rev: saved.rev }
          notify()
          return true
        } catch {
          return false
        }
      },
      /**
       * Filter only the sidebar; keep the active editor and pending save untouched.
       * @param {string} text Search text from the host sub-input.
       * @returns {void} No return value.
       */
      search(text) {
        api.query = String(text || '')
        notify()
      },
      /**
       * Build the sidebar using the full layout before applying a search filter.
       * @returns {Map} Nonempty groups of matching sheets.
       */
      visibleGroups() {
        const groups = groupPapers(store.papers, layout.orders || {})
        for (const [key, papers] of groups) {
          const matches = papers.filter((p) =>
            matchesPaper(p, api.query, p._id === store.currentId ? app.state.calcList : p.calcList)
          )
          if (matches.length) groups.set(key, matches)
          else groups.delete(key)
        }
        return groups
      },
      /**
       * List matching records in their sidebar order.
       * @returns {Array} Matching records.
       */
      visiblePapers() {
        return [...api.visibleGroups().values()].flat()
      },
      /**
       * Persist one group or row move without changing timestamps or editor contents.
       * @param {string} group Date, pinned section, or day headers.
       * @param {string} from Dragged identity.
       * @param {string} to Drop target identity.
       * @param {boolean} after Drop below the target.
       * @returns {boolean} Whether a valid move was accepted.
       */
      move(group, from, to, after) {
        if (from === to) return false
        try {
          // Read the latest revision so another window's changes to a different group survive.
          layout = store.db.get(layoutKey) || { _id: layoutKey, orders: {} }
          const groups = groupPapers(store.papers, layout.orders || {})
          const sequence =
            group === daysScope
              ? [...groups.keys()].filter((k) => k !== pinnedGroup)
              : (groups.get(group) || [])
                  .filter((p) => !scope.PaperCore.isUntouched(p))
                  .map((p) => p._id)
          if (!sequence.includes(from) || !sequence.includes(to)) return false
          const next = sequence.filter((id) => id !== from)
          next.splice(next.indexOf(to) + Number(after), 0, from)
          const doc = { ...layout, orders: { ...layout.orders, [group]: next } }
          const saved = store.db.put(doc)
          if (!saved?.ok || !saved.rev) throw new Error('order')
          layout = { ...doc, _rev: saved.rev }
          notify()
          return true
        } catch {
          notify('排序未保存，请重试', true)
          return false
        }
      },
      /**
       * Persist a pin without selecting that sheet or losing editor changes on conflict.
       * @param {string} id Identity of the history row.
       * @returns {boolean} Whether the pin change was saved.
       */
      togglePin(id) {
        const paper = store.papers.find((item) => item._id === id)
        if (!paper || !api.flush() || scope.PaperCore.isUntouched(paper)) return false
        // Commit a copy with the revision obtained by flushing pending edits first.
        const next = { ...paper }
        if (next.pinned) delete next.pinned
        else next.pinned = true
        try {
          const result = store.db.put(next)
          if (!result?.ok || !result.rev) {
            notify(
              result?.name === 'conflict'
                ? '置顶状态未保存：稿纸已被其他窗口修改，请重新打开'
                : '置顶状态保存失败，请重试',
              true
            )
            return false
          }
          paper._rev = result.rev
          if (next.pinned) paper.pinned = true
          else delete paper.pinned
          notify(next.pinned ? '已置顶' : '已取消置顶')
          return true
        } catch {
          notify('置顶状态保存失败，请重试', true)
          return false
        }
      },
      /**
       * Commit protection against the latest revision before updating the editor.
       * @param {string} id Existing sheet identifier.
       * @returns {boolean} Whether the revision was committed.
       */
      toggleLock(id) {
        if (!api.flush()) return false
        const paper = store.papers.find((item) => item._id === id)
        if (!paper?._rev) return false
        try {
          const copy = { ...paper, locked: !paper.locked }
          const result = store.db.put(copy)
          if (!result?.ok || !result.rev) throw new Error()
          Object.assign(paper, { locked: copy.locked, _rev: result.rev })
          notify(copy.locked ? '已锁定，右键可解锁' : '已解锁')
          return true
        } catch {
          notify('锁定状态未保存，请重新打开稿纸', true)
          return false
        }
      },
      /**
       * Create a separate revision without inheriting pin, lock or source identity.
       * @param {string} id Source sheet.
       * @returns {boolean} Whether a new copy was saved.
       */
      duplicate(id) {
        if (!api.flush()) return false
        const source = store.papers.find((item) => item._id === id)
        if (!source || scope.PaperCore.isUntouched(source)) return false
        const prior = store.currentId
        const old = store.papers.slice()
        let copy
        try {
          const blank = store.papers.find(scope.PaperCore.isUntouched)
          if (blank) old[old.indexOf(blank)] = structuredClone(blank)
          copy = store.create()
          const automatic = source.label === scope.PaperCore.defaultTitle(source.createAt)
          // A reused blank may have been created on a different day.
          copy.createAt = store.now()
          copy.label =
            (automatic ? paperDate(source.createAt) : source.label).slice(0, 115) + ' 副本'
          copy.calcList = cleanRows(source.calcList)
          store.changed(copy)
          store.flush()
        } catch {
          // Roll back the in-memory draft as well as selection after failed writes.
          if (copy) {
            store.dirty.delete(copy._id)
            store.papers = old
            store.select(prior)
          }
          notify('复制失败，请检查存储空间或稿纸数量', true)
          return false
        }
        api.query = ''
        api.restore()
        return true
      },
      /**
       * Capture mutations made directly by original row components.
       * @returns {void} No return value.
       */
      capture() {
        if (restoring) return
        const paper = store.current()
        if (paper.locked) return
        const rows = cleanRows(app.state.calcList)
        if (JSON.stringify(rows) === JSON.stringify(cleanRows(paper.calcList))) return
        paper.calcList = rows
        store.changed(paper)
        clearTimeout(timer)
        timer = setTimeout(api.flush, 500)
        notify('正在保存…')
      },
      /**
       * Flush synchronously before changing identity.
       * @returns {boolean} Save succeeded.
       */
      flush() {
        clearTimeout(timer)
        try {
          api.capture()
          clearTimeout(timer)
          store.flush()
          notify(store.current()._rev ? '已自动保存' : '输入后自动保存')
          return true
        } catch (error) {
          notify(error.message, true)
          return false
        }
      },
      /**
       * Restore original editor rows using its own recalculation path.
       * @returns {void} No return value.
       */
      restore() {
        restoring = true
        const rows = cleanRows(store.current().calcList)
        if (scope.PaperHistory.evaluate)
          scope.PaperHistory.recalculate(rows, scope.PaperHistory.evaluate)
        refresh(rows)
        // React commits the restoration before releasing mutation detection.
        app.setState({}, () => {
          restoring = false
          notify('输入后自动保存')
        })
      },
      /**
       * Switch records only after durable saving succeeds.
       * @param {string} id Existing ID, or empty for a new paper.
       * @returns {boolean} Navigation succeeded.
       */
      navigate(id) {
        if (!api.flush()) return false
        if (id) store.select(id)
        else {
          try {
            store.create()
          } catch (error) {
            notify(error.message, true)
            return false
          }
          api.query = ''
        }
        api.restore()
        return true
      },
      /**
       * Rename and save the active record through the original save dialog.
       * @param {string} label User-entered label.
       * @returns {boolean} Save succeeded.
       */
      save(label) {
        if (store.current().locked) return false
        api.capture()
        store.current().label = label || store.current().label
        store.changed(store.current())
        return api.flush()
      },
      /**
       * Rename any listed paper; an empty name restores its automatic date title.
       * @param {string} id Paper identity.
       * @param {string} label User-entered name.
       * @returns {boolean} Save succeeded or nothing changed.
       */
      rename(id, label) {
        const paper = store.papers.find((item) => item._id === id)
        if (!paper || paper.locked) return false
        const next =
          String(label || '')
            .trim()
            .slice(0, 120) || scope.PaperCore.defaultTitle(paper.createAt)
        if (next === paper.label) {
          notify(paper._rev ? '已自动保存' : '输入后自动保存')
          return true
        }
        if (id === store.currentId) api.capture()
        paper.label = next
        store.changed(paper)
        return api.flush()
      },
      /**
       * Read the undo batch and expire snapshots without modifying durable records.
       * @returns {object} Remaining count and milliseconds for the current deletion batch.
       */
      undoState() {
        const remaining = Math.max(0, undoDeadline - now())
        if (!remaining) {
          deleted = []
          clearTimeout(undoTimer)
        }
        return { count: deleted.length, remaining }
      },
      /**
       * Delete immediately and retain all consecutive snapshots for a two-second undo.
       * @param {string} id Paper selected by its sidebar delete button.
       * @returns {boolean} Whether deletion succeeded; failures retain the editor and pending save.
       */
      remove(id) {
        const paper = store.papers.find((item) => item._id === id)
        if (!paper || paper.locked) return false
        const snapshot = JSON.parse(JSON.stringify(paper))
        const wasCurrent = id === store.currentId
        // Read live rows before deleting, including edits not yet observed by autosave.
        if (wasCurrent && !restoring) snapshot.calcList = cleanRows(app.state.calcList)
        // The reusable empty editor is not saved history; deleting it only creates another blank.
        if (scope.PaperCore.isUntouched(snapshot)) return false
        try {
          let revision
          // Unsaved working sheets have no database record; never save them merely to delete them.
          if (paper._rev) {
            const result = store.db.remove({ _id: paper._id, _rev: paper._rev })
            if (!result || result.ok !== true) {
              notify(
                result?.name === 'conflict'
                  ? '删除冲突：稿纸已被其他窗口修改，请重新打开后再试'
                  : '删除失败：稿纸仍保留，请重试',
                true
              )
              return false
            }
            revision = result.rev
          }
          api.undoState()
          deleted.push({ paper: snapshot, revision, wasCurrent })
          undoDeadline = now() + 2000
          clearTimeout(undoTimer)
          undoTimer = setTimeout(() => {
            api.undoState()
            notify()
          }, 2000)
          undoTimer.unref?.()
          // Remove the dirty identity before restoring a different editor; close/reload needs no commit.
          api.removed(id)
          return true
        } catch {
          notify('删除失败：稿纸仍保留，请重试', true)
          return false
        }
      },
      /**
       * Restore the entire undo batch without overwriting newer database revisions or editor input.
       * @returns {boolean} Whether every pending snapshot was restored successfully.
       */
      undoRemove() {
        if (!api.undoState().count) return false
        // Honor a click made within the deadline even if flushing another paper takes time.
        const batch = deleted
        if (!api.flush()) return false
        const restored = []
        const failed = []
        for (const entry of batch) {
          const paper = JSON.parse(JSON.stringify(entry.paper))
          // Use the deletion tombstone revision; concurrent recreation must fail instead of overwrite.
          delete paper._rev
          if (entry.revision) paper._rev = entry.revision
          try {
            if (entry.paper._rev || !scope.PaperCore.isUntouched(paper)) {
              const result = store.db.put(paper)
              if (!result || result.ok !== true || !result.rev) throw new Error('restore failed')
              paper._rev = result.rev
            }
            store.papers.push(paper)
            restored.push({ paper, wasCurrent: entry.wasCurrent })
          } catch {
            failed.push(entry)
          }
        }
        deleted = failed
        store.papers.sort((a, b) => b.createAt - a.createAt || b._id.localeCompare(a._id))
        const previous = restored.filter((entry) => entry.wasCurrent).at(-1)
        // Only replace the disposable blank; keep any new input or explicit navigation intact.
        if (previous && scope.PaperCore.isUntouched(store.current())) {
          const blank = store.currentId
          store.papers = store.papers.filter((paper) => paper._id !== blank)
          store.dirty.delete(blank)
          store.select(previous.paper._id)
          api.restore()
        }
        if (!deleted.length) clearTimeout(undoTimer)
        notify(
          failed.length ? '撤回失败：存储异常或稿纸已变化，请重试；未覆盖其他版本' : '已撤回删除',
          failed.length > 0
        )
        return failed.length === 0
      },
      /**
       * Forget a record explicitly removed through the original drawer.
       * @param {string} id Successfully deleted ID.
       * @returns {void} No return value.
       */
      removed(id) {
        store.papers = store.papers.filter((paper) => paper._id !== id)
        store.dirty.delete(id)
        if (store.currentId === id) {
          clearTimeout(timer)
          store.create()
          api.restore()
        }
        notify('已删除稿纸')
      }
    }
    return api
  }
  /**
   * Keep protected rows selectable for copying.
   * @param {object} history Current controller.
   * @returns {void} No return value.
   */
  function protect(history) {
    const locked = !!history.store.current()?.locked
    for (const grip of document.querySelectorAll('#root .paper-row-grip')) {
      const editable = !locked && !!grip.closest('.calc')?.querySelector('textarea')?.value.trim()
      if (grip.draggable !== editable) grip.draggable = editable
    }
    for (const field of document.querySelectorAll('#root textarea')) field.readOnly = locked
  }
  function moveRows(rows, source, target, after) {
    const from = rows.indexOf(source)
    if (from < 0 || !source.expression?.trim() || source === target || !rows.includes(target))
      return rows
    const next = rows.slice()
    next.splice(from, 1)
    const at = next.indexOf(target) + (after && target.expression?.trim() ? 1 : 0)
    if (at === from) return rows
    next.splice(at, 0, source)
    return next
  }
  function bindRowDrag(history) {
    const root = document.getElementById('root')
    if (!root) return
    let drag, mark
    const rowFor = (el) =>
      history.app.state.calcList.find((row) => row.key === el.querySelector('textarea')?.id)
    const clearMark = () => {
      mark?.classList.remove('paper-before', 'paper-after')
      mark = null
    }
    const cancel = () => {
      clearMark()
      drag = null
    }
    root.addEventListener('dragstart', (event) => {
      if (!event.target.closest('.paper-row-grip')) return
      const row = rowFor(event.target.closest('.calc'))
      const paper = history.store.current()
      if (paper.locked || !row?.expression?.trim()) {
        event.preventDefault()
        return
      }
      drag = { paper, row }
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('application/x-paper-row', row.key)
    })
    function locate(event) {
      clearMark()
      if (!drag || drag.paper !== history.store.current() || drag.paper.locked) return
      const el = event.target.closest('.calc')
      if (!el) return
      const target = rowFor(el)
      if (!target || target === drag.row) return
      const rect = el.getBoundingClientRect()
      const after = !!target.expression?.trim() && event.clientY > rect.top + rect.height / 2
      event.preventDefault()
      return { el, target, after }
    }
    root.addEventListener('dragover', (event) => {
      const hit = locate(event)
      if (!hit) return
      event.dataTransfer.dropEffect = 'move'
      mark = hit.el
      mark.classList.add(hit.after ? 'paper-after' : 'paper-before')
    })
    root.addEventListener('drop', (event) => {
      const hit = locate(event)
      const row = drag?.row
      cancel()
      if (!hit) return
      const app = history.app
      const rows = moveRows(app.state.calcList, row, hit.target, hit.after)
      if (rows === app.state.calcList) return
      recalculate(rows, scope.PaperHistory.evaluate)
      app.setState({ calcList: rows }, () => history.flush())
    })
    document.addEventListener('dragend', cancel, true)
    scope.addEventListener('blur', cancel)
  }
  /**
   * Mount a narrow date sidebar without replacing original editor markup.
   * @param {object} history History controller.
   * @returns {Function} Feedback renderer.
   */
  function mount(history) {
    bindRowDrag(history)
    const popup = document.createElement('div')
    popup.id = 'paper-actions'
    popup.hidden = true
    document.body.append(popup)
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!popup.contains(e.target)) popup.hidden = true
      },
      true
    )
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && !popup.hidden) {
          popup.hidden = true
          e.stopImmediatePropagation()
        }
      },
      true
    )
    window.addEventListener('blur', () => {
      popup.hidden = true
    })
    /**
     * Provide per-sheet commands without adding permanent toolbar clutter.
     * @param {MouseEvent} e Context click.
     * @param {object} paper Chosen history record.
     * @param {object} [line] Optional single expression.
     * @returns {void} No return value.
     */
    function menu(e, paper, line) {
      e.preventDefault()
      e.stopPropagation()
      popup.replaceChildren()
      const id = paper._id
      const actions = [
        [
          '复制为新稿',
          () => {
            const hadSearch = !!history.query
            if (!history.duplicate(id)) return
            folded.delete(dayFormat.format(history.store.current().createAt))
            if (hadSearch)
              void Promise.resolve(scope.ztools.setSubInputValue?.('')).catch(() =>
                render('请清空顶部搜索框', true)
              )
            render('已复制为新稿')
            list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
          }
        ],
        [paper.locked ? '解锁稿纸' : '锁定稿纸', () => history.toggleLock(id)]
      ]
      if (line?.expression) actions.push(['复制本行图片', () => copyImage([line])])
      actions.push([
        '复制整份图片',
        () => {
          if (id !== history.store.currentId && !history.navigate(id)) return
          history.app.setState({}, () => copyImage(history.app.state.calcList))
        }
      ])
      for (const [label, run] of actions) {
        const action = document.createElement('button')
        action.textContent = label
        action.onclick = (event) => {
          event.stopPropagation()
          popup.hidden = true
          run()
        }
        popup.append(action)
      }
      popup.hidden = false
      popup.style.left = Math.max(0, Math.min(e.clientX, innerWidth - popup.offsetWidth - 5)) + 'px'
      popup.style.top =
        Math.max(0, Math.min(e.clientY, innerHeight - popup.offsetHeight - 5)) + 'px'
    }
    document.getElementById('root').addEventListener('contextmenu', (e) => {
      const line = history.app.state.calcList.find((r) => r.key === e.target.id)
      if (line?.expression && !e.shiftKey) menu(e, history.store.current(), line)
    })
    /**
     * Compose a crisp PNG from the original calculated values without screen capture.
     * @param {Array} rows Original editor rows.
     * @returns {void} No return value.
     */
    function copyImage(rows) {
      try {
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d')
        const lines = []
        for (const row of rows) {
          if (!row.expression && !row.remark) continue
          for (const [text, size, color, right] of [
            [row.remark, 23, '#64748b', false],
            [row.expression, 32, '#263842', false],
            [row.result != null && row.result !== '' ? '= ' + row.result : '', 38, '#0f172a', true]
          ]) {
            if (!text) continue
            ctx.font = size + 'px sans-serif'
            let line = ''
            for (const c of String(text)) {
              if (c === '\n' || ctx.measureText(line + c).width > 880) {
                lines.push({ line, size, color, right })
                line = ''
                if (lines.length > 300) throw new Error()
              }
              if (c !== '\n') line += c
            }
            lines.push({ line, size, color, right })
          }
          lines.push({ gap: true })
          if (lines.length > 300) throw new Error()
        }
        canvas.width = 960
        const h = lines.reduce((s, l) => s + (l.gap ? 26 : l.size + 15), 48)
        if (h > 15000 || !lines.length) throw new Error()
        canvas.height = h
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, 960, h)
        let y = 24
        for (const l of lines) {
          if (l.gap) {
            y += 13
            ctx.fillStyle = '#e2e8f0'
            ctx.fillRect(40, y, 880, 1)
            y += 13
            continue
          }
          ctx.fillStyle = l.color
          ctx.font = l.size + 'px sans-serif'
          ctx.textAlign = l.right ? 'right' : 'left'
          y += l.size + 15
          ctx.fillText(l.line, l.right ? 920 : 40, y - 8)
        }
        if (!scope.ztools.copyImage(canvas.toDataURL('image/png'))) throw new Error()
        history.app.showMessage('图片已复制')
      } catch {
        history.app.showMessage('图片复制失败，请尝试单行复制', 'error')
      }
    }
    const aside = document.createElement('aside')
    aside.id = 'paper-history'
    aside.setAttribute('aria-label', '稿纸历史')
    const toggle = document.createElement('button')
    toggle.id = 'history-toggle'
    toggle.type = 'button'
    toggle.setAttribute('aria-controls', aside.id)
    toggle.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>'
    toggle.onclick = (event) => {
      event.stopPropagation()
      if (!history.setSidebarHidden(!history.sidebarHidden)) {
        history.app.showMessage('侧栏状态未能保存，请重试', 'error')
      }
    }
    const button = document.createElement('button')
    button.id = 'history-new'
    button.type = 'button'
    button.title = '新建稿纸'
    button.setAttribute('aria-label', '新建稿纸')
    button.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span>新建稿纸</span>'
    button.onclick = (event) => {
      event.stopPropagation()
      void createPaper()
    }
    const list = document.createElement('nav')
    list.id = 'history-list'
    const status = document.createElement('button')
    status.id = 'history-status'
    status.onclick = () => history.flush()
    const toast = document.createElement('div')
    toast.id = 'history-delete-toast'
    toast.hidden = true
    toast.setAttribute('role', 'status')
    const toastText = document.createElement('span')
    const undo = document.createElement('button')
    undo.id = 'history-delete-undo'
    undo.textContent = '撤回'
    undo.onclick = () => history.undoRemove()
    toast.append(toastText, undo)
    aside.append(list, status, button)
    let toastTimer
    /**
     * Update only the small undo toast while its deadline is running.
     * @returns {void} No return value.
     */
    function renderToast() {
      clearTimeout(toastTimer)
      const pending = history.undoState()
      toast.hidden = !pending.count
      if (!pending.count) return
      toastText.textContent = `已删除 ${pending.count} 份稿纸 · ${Math.ceil(pending.remaining / 1000)} 秒`
      toastTimer = setTimeout(renderToast, 100)
    }
    // Original window click handler focuses the last formula; history owns its clicks.
    aside.addEventListener('click', (event) => event.stopPropagation())
    toast.addEventListener('click', (event) => event.stopPropagation())
    document.body.append(aside, toggle, toast)
    // Rename state survives list rebuilds triggered by autosave feedback.
    let editing = null
    let rebuilding = false
    const folded = new Set()
    const searchFolded = new Set()
    /**
     * Reveal the new or reusable sheet and return keyboard input to its calculator.
     * @returns {Promise<void>} Completes once the host has cleared its search input.
     */
    async function createPaper() {
      const hadSearch = !!history.query
      if (!history.navigate()) return
      const paper = history.store.current()
      folded.delete(dayFormat.format(paper.createAt))
      render()
      const selected = list.querySelector('.history-item[aria-current="true"]')
      selected?.scrollIntoView({ block: 'nearest' })
      // The host focuses its search field when setting its value; restore editor focus afterwards.
      if (hadSearch) {
        try {
          const cleared = await scope.ztools.setSubInputValue('')
          if (cleared === false) throw new Error()
        } catch {
          render('新稿已打开，顶部搜索框未能清空', true)
          return
        }
        if (history.store.currentId !== paper._id || history.query) return
        scope.ztools.subInputBlur?.()
      }
      document.querySelector('.calc textarea')?.focus({ preventScroll: true })
    }
    scope.addEventListener('keydown', (event) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.code === 'KeyN' &&
        !event.repeat &&
        !event.isComposing
      ) {
        event.preventDefault()
        void createPaper()
      }
    })
    let previousQuery = ''
    let drag = null
    let indicated = null
    /**
     * Finish the native drag session and clear its insertion mark.
     * @returns {void} No return value.
     */
    function endDrag() {
      if (indicated) delete indicated.dataset.drop
      indicated = null
      drag = null
    }
    list.addEventListener('dragstart', (event) => {
      const source = event.target.closest('[data-sort-id]')
      if (!source || !event.dataTransfer) return
      drag = { group: source.dataset.sortGroup, id: source.dataset.sortId }
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('application/x-ztools-paper-order', drag.id)
    })
    list.addEventListener('dragover', (event) => {
      if (indicated) delete indicated.dataset.drop
      indicated = null
      const target = event.target.closest('[data-sort-id]')
      if (!drag || target?.dataset.sortGroup !== drag.group || target.dataset.sortId === drag.id)
        return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      const rect = target.getBoundingClientRect()
      target.dataset.drop = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
      indicated = target
    })
    list.addEventListener('drop', (event) => {
      const target = event.target.closest('[data-sort-id]')
      if (!drag || !target || target !== indicated) return
      event.preventDefault()
      const { group, id } = drag
      const after = target.dataset.drop === 'after'
      endDrag()
      history.move(group, id, target.dataset.sortId, after)
      render()
    })
    list.addEventListener('dragend', () => {
      endDrag()
      render()
    })
    let last = ['', false]
    /**
     * Refresh matching history rows without navigating away from the current paper.
     * @param {string} message Latest save feedback.
     * @param {boolean} error Whether saving failed.
     * @returns {void} No return value.
     */
    const render = (message = last[0], error = last[1]) => {
      last = [message, error]
      protect(history)
      aside.hidden = history.sidebarHidden
      // Keep the same new-paper control reachable when its usual parent is hidden.
      const buttonParent = aside.hidden ? document.body : aside
      if (button.parentElement !== buttonParent) buttonParent.append(button)
      document.body.classList.toggle('paper-history-hidden', aside.hidden)
      toggle.setAttribute('aria-expanded', String(!aside.hidden))
      toggle.title = aside.hidden ? '展开稿纸历史' : '收起稿纸历史'
      toggle.setAttribute('aria-label', toggle.title)
      renderToast()
      status.textContent = message
      status.dataset.error = String(error)
      // A pending autosave may finish during a drag. Keep the source DOM until drop or cancellation.
      if (drag) return
      rebuilding = true
      list.replaceChildren()
      rebuilding = false
      const groups = history.visibleGroups()
      if (history.query !== previousQuery) searchFolded.clear()
      previousQuery = history.query
      const collapsed = history.query.trim() ? searchFolded : folded
      if (!groups.size) {
        const empty = document.createElement('p')
        empty.id = 'history-empty'
        empty.setAttribute('role', 'status')
        empty.textContent = '没有匹配的稿纸，清空搜索可查看全部'
        list.append(empty)
      }
      for (const [key, papers] of groups) {
        const section = document.createElement('details')
        section.className = 'history-day'
        section.open = !collapsed.has(key)
        const heading = document.createElement('summary')
        heading.textContent = key === pinnedGroup ? '置顶' : key
        if (key !== pinnedGroup) {
          heading.draggable = true
          heading.dataset.sortGroup = daysScope
          heading.dataset.sortId = key
        }
        heading.onclick = (event) => {
          event.preventDefault()
          section.open = !section.open
          if (section.open) collapsed.delete(key)
          else collapsed.add(key)
        }
        section.append(heading)
        list.append(section)
        for (const paper of papers) {
          const row = document.createElement('div')
          row.className = 'history-row'
          row.setAttribute('aria-current', String(paper._id === history.store.currentId))
          const untouched = scope.PaperCore.isUntouched(paper)
          if (!untouched) row.oncontextmenu = (e) => menu(e, paper)
          row.classList.toggle('locked', !!paper.locked)
          const date = document.createElement('small')
          date.textContent = untouched
            ? '空白稿纸'
            : key === pinnedGroup
              ? paperDate(paper.createAt)
              : timeFormat.format(paper.createAt)
          date.title = untouched ? '输入后自动保存' : paperDate(paper.createAt)
          const automatic = scope.PaperCore.defaultTitle(paper.createAt)
          if (editing?.id === paper._id) {
            row.append(editor(date, automatic))
            section.append(row)
            continue
          }
          const item = document.createElement('button')
          item.className = 'history-item'
          item.dataset.id = paper._id
          if (!untouched) {
            item.draggable = true
            item.dataset.sortId = paper._id
            item.dataset.sortGroup = key
          }
          item.setAttribute('aria-current', row.getAttribute('aria-current'))
          const custom = paper.label && paper.label !== automatic
          const title = document.createElement('span')
          title.textContent = custom ? paper.label : date.textContent
          item.title = untouched ? '输入后自动保存' : title.textContent
          item.append(title)
          if (custom) item.append(date)
          item.onclick = () => history.navigate(paper._id)
          item.ondblclick = () => startEditing(paper)
          const rename = document.createElement('button')
          rename.className = 'history-rename'
          rename.title = '重命名'
          rename.setAttribute('aria-label', '重命名')
          rename.innerHTML =
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>'
          rename.onclick = () => startEditing(paper)
          const remove = document.createElement('button')
          remove.className = 'history-delete'
          remove.title = '删除稿纸'
          remove.setAttribute('aria-label', '删除稿纸')
          remove.innerHTML =
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></svg>'
          remove.onclick = () => history.remove(paper._id)
          row.append(item)
          if (!paper.locked) row.append(rename)
          if (!untouched) {
            const pin = document.createElement('button')
            pin.className = 'history-pin'
            pin.title = paper.pinned ? '取消置顶' : '置顶稿纸'
            pin.setAttribute('aria-label', pin.title)
            pin.setAttribute('aria-pressed', String(paper.pinned === true))
            pin.innerHTML =
              '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3h8l-1 7 3 3v2H6v-2l3-3-1-7Z"/><path d="M12 15v6"/></svg>'
            pin.onclick = () => history.togglePin(paper._id)
            row.append(pin)
            if (!paper.locked) row.append(remove)
          }
          section.append(row)
        }
      }
      const input = list.querySelector('.history-rename-input')
      if (input) {
        input.focus()
        input.setSelectionRange(editing.start, editing.end)
      }
    }
    /**
     * Begin inline renaming with the whole current name selected.
     * @param {object} paper Paper to rename.
     * @returns {void} No return value.
     */
    function startEditing(paper) {
      if (paper.locked) return
      const value = paper.label === scope.PaperCore.defaultTitle(paper.createAt) ? '' : paper.label
      editing = { id: paper._id, value, start: 0, end: value.length }
      render()
    }
    /**
     * Commit or abandon the pending rename exactly once.
     * @param {boolean} save Whether to persist the typed name.
     * @returns {void} No return value.
     */
    function finishEditing(save) {
      if (!editing) return
      const { id, value } = editing
      editing = null
      if (!save || !history.rename(id, value)) render()
    }
    /**
     * Build the inline name field; the original editor never sees its keystrokes.
     * @param {HTMLElement} date Creation date label.
     * @param {string} automatic Automatic title shown as the placeholder.
     * @returns {HTMLElement} Editing block.
     */
    function editor(date, automatic) {
      const block = document.createElement('div')
      block.className = 'history-item editing'
      const input = document.createElement('input')
      input.className = 'history-rename-input'
      input.maxLength = 120
      input.value = editing.value
      input.placeholder = automatic
      const remember = () => {
        if (!editing) return
        editing.value = input.value
        editing.start = input.selectionStart
        editing.end = input.selectionEnd
      }
      input.oninput = remember
      input.onselect = remember
      input.onkeyup = remember
      input.onkeydown = (event) => {
        event.stopPropagation()
        if (event.isComposing) return
        if (event.key === 'Enter') {
          event.preventDefault()
          finishEditing(true)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          finishEditing(false)
        }
      }
      input.onblur = () => {
        if (!rebuilding) finishEditing(true)
      }
      block.append(input, date)
      return block
    }
    return render
  }
  /**
   * Add history around the original class, leaving original rows and evaluator intact.
   * @param {Function} Base Original application React class.
   * @returns {Function} History-enabled subclass.
   */
  function extend(Base) {
    return class extends Base {
      /**
       * Wrap callbacks before their first React render.
       * @param {...unknown} args Original constructor arguments.
       * @returns {object} Original calculator with history bridge.
       */
      constructor(...args) {
        super(...args)
        try {
          const db = scope.ztools.db
          const channel =
            typeof scope.BroadcastChannel === 'function' && scope.document
              ? new scope.BroadcastChannel('ztools-paper-revision-v1')
              : null
          this.channel = channel
          const store = new scope.PaperCore.PaperStore(
            channel
              ? {
                  get: (id) => db.get(id),
                  allDocs: (key) => db.allDocs(key),
                  ...Object.fromEntries(
                    ['put', 'remove'].map((method) => [
                      method,
                      (doc) => {
                        const result = db[method](doc)
                        if (result?.ok && this.channel) channel.postMessage('changed')
                        return result
                      }
                    ])
                  )
                }
              : db
          )
          const refresh = this.handleRefreshPaper
          this.history = controller(this, store, refresh, (message, error) =>
            this.historyFeedback?.(message, error)
          )
          // Block original toolbar and keyboard shortcuts as well as direct edits.
          for (const name of [
            'handleClearClick',
            'handleRemarkClick',
            'handleRemarkInputSend',
            'handleOpenSaveDialog'
          ]) {
            const fn = this[name]
            this[name] = (...args) => {
              if (!store.current().locked) return fn(...args)
              this.showMessage('稿纸已锁定')
            }
          }
          const change = this.handleExpressionChange
          /**
           * Capture only changes from a row still owned by the displayed paper.
           * @param {...unknown} values Original row and change event arguments.
           * @returns {void} No return value.
           */
          this.handleExpressionChange = (...values) => {
            if (store.current().locked || !this.state.calcList.includes(values[0])) return
            change(...values)
            if (scope.PaperHistory.evaluate) {
              scope.PaperHistory.recalculate(this.state.calcList, scope.PaperHistory.evaluate)
              this.forceUpdate()
            }
            this.history.capture()
          }
          // Original blur uses indexOf(row) and splice(index, 1). A queued event from an
          // unmounted row has index -1 and would remove the NEW paper's last input row.
          for (const name of [
            'handleExpressionBlur',
            'handleExpressionFocus',
            'handleExpressionKeydown'
          ]) {
            const original = this[name]
            /**
             * Forward only events whose original row still belongs to the current editor.
             * @param {object} row Original React row identity, possibly from a replaced paper.
             * @param {...unknown} values Original event arguments.
             * @returns {unknown} The original callback result, or undefined for a stale row.
             */
            this[name] = (row, ...values) => {
              if (store.current().locked || !this.state.calcList.includes(row)) return
              return original(row, ...values)
            }
          }
          this.handleRefreshPaper = (rows, id) => (id ? this.history.navigate(id) : refresh(rows))
          this.handleSavePaper = (label) => {
            if (this.history.save(label)) this.handleCloseSaveDialog()
          }
          active = this.history
        } catch (error) {
          this.historyError = error.message
        }
      }
      /**
       * Connect the host search to history and install lifecycle flushes.
       * @returns {void} No return value.
       */
      componentDidMount() {
        super.componentDidMount()
        if (!this.history) {
          this.showMessage(this.historyError, 'error')
          document.querySelectorAll('textarea').forEach((input) => {
            input.disabled = true
          })
          return
        }
        owner = this.history.app
        this.historyFeedback = mount(this.history)
        if (this.channel) {
          let timer
          const sync = () => {
            clearTimeout(timer)
            timer = setTimeout(() => {
              try {
                this.history.sync()
              } catch {
                this.historyFeedback('同步失败，保留本地稿纸', true)
              }
            }, 100)
          }
          this.channel.onmessage = sync
          scope.addEventListener('focus', sync)
          scope.addEventListener('beforeunload', () => {
            clearTimeout(timer)
            this.channel.close()
            this.channel = null
          })
        }
        this.history.restore()
        // Keep normal formula focus; the host forwards input in embedded and detached windows.
        scope.ztools.setSubInput?.(
          ({ text }) => this.history.search(text),
          '搜索稿纸名称、公式、备注或日期',
          false
        )
        scope.addEventListener('blur', () => this.history.flush())
        scope.addEventListener('beforeunload', () => this.history.flush())
        scope.ztools.onPluginOut?.(() => {
          scope.document?.getElementById?.('paper-guide')?.remove()
          this.history.flush()
        })
      }
      /**
       * Capture remark, clear and host payload changes.
       * @returns {void} No return value.
       */
      componentDidUpdate() {
        // React can replace a textarea on navigation; reapply read-only state.
        if (this.history) protect(this.history)
        this.history?.capture()
      }
    }
  }
  // All scale factors are exact decimal strings. Arithmetic stays in the original engine.
  const fxKey = 'paper.fx.ecb.v1'
  const hintKey = 'paper.guide.rows.v1'
  const money =
    /^(.*?)\s*(USD|EUR|CNY|RMB|GBP|HKD|JPY|CAD|AUD|SGD|CHF|NZD|INR|KRW|THB|MXN|BRL|TRY|ZAR|IDR|PHP|MYR|PLN|SEK|NOK|DKK|CZK|HUF|RON|ILS|ISK)(?:\s*(?:to|转换为|换算成|转为|转|→|->)\s*|\s+)([A-Z]{3})$/i
  const code = (s) => s.toUpperCase().replace(/^RMB$/, 'CNY')
  function validTable(data, now) {
    if (data?.base !== 'EUR' || !/^\d{4}-\d{2}-\d{2}$/.test(data.date)) return false
    const age = now - Date.parse(data.date)
    return (
      age >= -86400000 &&
      age < 8 * 86400000 &&
      data.rates?.USD > 0 &&
      data.rates.CNY > 0 &&
      Object.entries(data.rates).every(
        ([k, v]) => /^[A-Z]{3}$/.test(k) && Number.isFinite(v) && v > 0 && v < 1e8
      )
    )
  }
  function conversion(match, table) {
    const rate = (k) => (code(k) === 'EUR' ? 1 : table?.rates[code(k)])
    const a = rate(match[2]),
      b = rate(match[3])
    return a && b ? '(' + (match[1].trim() || '1') + ')*' + b + '/' + a : ''
  }
  let table,
    pending,
    retry = 0,
    owner
  const loadRates = async (fetcher, now) => {
    const response = await fetcher('https://api.frankfurter.dev/v1/latest', {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(5000)
    })
    if (!response.ok) throw new Error('FX unavailable')
    const data = await response.json()
    if (!validTable(data, now)) throw new Error('Invalid FX table')
    return { base: 'EUR', date: data.date, rates: data.rates, checked: now }
  }
  function guide() {
    if (!scope.document?.body || document.getElementById('paper-guide')) return
    try {
      if (scope.localStorage.getItem(hintKey)) return
    } catch {
      /* Storage may be unavailable. Continue in memory. */
    }
    const box = document.createElement('aside')
    box.id = 'paper-guide'
    box.textContent =
      '输入 usd cny 查汇率。可同一行写「单价=5，数量=6」，下一行写「单价×数量」。拖动等号调整行序。'
    for (const label of ['知道了', '不再显示']) {
      const button = document.createElement('button')
      button.textContent = label
      button.onmousedown = (e) => e.preventDefault()
      button.onclick = () => {
        if (label === '不再显示')
          try {
            scope.localStorage.setItem(hintKey, '1')
          } catch {
            /* Storage may be unavailable. Continue in memory. */
          }
        box.remove()
      }
      box.append(button)
    }
    document.body.append(box)
  }
  // Round the displayed monetary amount in decimal, retaining full precision for variables.
  function moneyDisplay(value, places = 2) {
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value)
    if (!match) return value
    const fraction = (match[3] || '').padEnd(places + 1, '0')
    const pennies =
      BigInt(match[2] + fraction.slice(0, places)) + (fraction[places] >= '5' ? 1n : 0n)
    const scale = 10n ** BigInt(places)
    return (
      (pennies && match[1] ? '-' : '') +
      String(pennies / scale) +
      '.' +
      String(pennies % scale).padStart(places, '0')
    )
  }
  function ratesFor(rows) {
    if (!scope.document?.body || !owner) return
    let tag = document.getElementById('paper-fx')
    const requested = rows
      .flat()
      .map((entry) => entry.pair)
      .filter(Boolean)
    if (!requested.length) {
      tag?.remove()
      return
    }
    const now = Date.now()
    if (!validTable(table, now)) {
      table = undefined
      try {
        const saved = JSON.parse(scope.localStorage.getItem(fxKey))
        if (validTable(saved, now)) table = saved
      } catch {
        /* Storage may be unavailable. Continue in memory. */
      }
    }
    if (!tag) {
      tag = document.createElement('button')
      tag.id = 'paper-fx'
      tag.title = '欧洲央行参考汇率，经 Frankfurter 提供。点击刷新，不发送算式。'
      tag.onclick = () => {
        retry = 0
        if (table) table.checked = 0
        ratesFor(owner.state.calcList.map((row) => statements(row.expression)))
      }
      document.body.append(tag)
    }
    if (!pending && now >= retry && !(table?.checked <= now && now - table.checked < 3600000)) {
      pending = loadRates(scope.fetch.bind(scope), now)
        .then((data) => {
          table = data
          retry = 0
          try {
            scope.localStorage.setItem(fxKey, JSON.stringify(data))
          } catch {
            /* Storage may be unavailable. Continue in memory. */
          }
        })
        .catch(() => {
          retry = Date.now() + 60000
        })
        .finally(() => {
          pending = null
          if (!owner || !scope.PaperHistory.evaluate) return
          recalculate(owner.state.calcList, scope.PaperHistory.evaluate)
          owner.forceUpdate()
        })
    }
    tag.textContent = table
      ? '欧洲央行参考汇率 · ' +
        table.date +
        (retry ? ' · 离线缓存' : pending ? ' · 刷新中' : '') +
        (requested.some((m) => !conversion(m, table)) ? ' · 币种暂不支持' : '')
      : pending
        ? '正在获取参考汇率…'
        : '汇率不可用 · 点击重试'
  }
  const measures = new Map()
  for (const [dimension, factors] of Object.entries({
    length: {
      'mm 毫米': '0.001',
      'cm 厘米': '0.01',
      'm 米': '1',
      'km 公里 千米': '1000',
      'in 英寸': '0.0254',
      'ft 英尺': '0.3048'
    },
    mass: {
      'mg 毫克': '0.001',
      'g 克': '1',
      'kg 千克 公斤': '1000',
      斤: '500',
      't 吨': '1000000',
      'lb 磅': '453.59237'
    },
    area: {
      'mm² mm2 平方毫米': '0.000001',
      'cm² cm2 平方厘米': '0.0001',
      'm² m2 ㎡ 平方米 平米': '1',
      'km² km2 平方公里': '1000000',
      'ha 公顷': '10000',
      'ft² ft2 平方英尺': '0.09290304'
    },
    volume: {
      'ml 毫升 cm³ cm3 立方厘米': '0.001',
      'l 升 dm³ dm3 立方分米': '1',
      'm³ m3 ㎥ 立方米 方': '1000',
      'mm³ mm3 立方毫米': '0.000001'
    }
  }))
    for (const [names, factor] of Object.entries(factors))
      for (const name of names.split(' ')) measures.set(name, { dimension, factor })

  const units = [...measures.keys()].sort((a, b) => b.length - a.length)
  // Original rows are mutable. Reuse results only when the resolved expression still matches.
  const computedRows = new WeakMap()
  const definitionPattern = /^([\p{L}_][\p{L}_0-9]*)\s*[=＝](?!=)(.*)$/u
  function statements(raw) {
    const text = (raw || '').trim()
    // Split only before another assignment. Preserve function arguments and thousands separators.
    const parts = definitionPattern.test(text)
      ? text.split(/[,，;；]\s*(?=[\p{L}_][\p{L}_0-9]*\s*[=＝](?!=))/u)
      : [text]
    return parts.map((part) => {
      const definition = part.trim().match(definitionPattern)
      const value = definition ? definition[2].trim() : part.trim()
      return { definition, value, pair: value.match(money) }
    })
  }
  // Business names are a fallback only. Never persist derived values into the paper.
  const businessNames = new Map()
  for (const group of [
    '出厂价 工厂价 采购价 成本单价 单件成本',
    '售价 单价 报价 销售单价 客户单价',
    '加价率',
    '利润率 毛利率',
    '数量 件数 qty QTY',
    '总成本 采购总额',
    '销售额 总价 订单金额 销售总额',
    '单件利润 单件毛利',
    '利润 毛利 总利润 总毛利',
    '汇率',
    '美元单价 美元售价 美元报价',
    '美元总价 美元销售额',
    '长 箱长',
    '宽 箱宽',
    '高 箱高',
    '每箱装量 每箱数量 装箱数',
    '箱数 总箱数',
    '单箱体积',
    '总体积 总方数 CBM cbm',
    '运费 总运费',
    '单件运费 每件运费',
    '每箱运费 单箱运费',
    '含运费成本 含运费单件成本',
    '含运费总成本',
    '扣运费后利润 扣运费后毛利'
  ]) {
    const names = group.split(' ')
    for (const name of names) businessNames.set(name, names[0])
  }
  const positiveInputs = new Set(['数量', '箱数', '每箱装量', '长', '宽', '高', '汇率'])
  const ratioNames = new Set(['加价率', '利润率'])
  // Evaluate with the original decimal calculator. Rules are ordered by preference.
  const relations = new Map(
    Object.entries({
      售价: ['出厂价*(1+加价率)', '出厂价/(1-利润率)', '美元单价*汇率', '销售额/数量'],
      出厂价: ['售价/(1+加价率)', '售价*(1-利润率)', '总成本/数量'],
      单件利润: ['售价-出厂价'],
      加价率: ['单件利润/出厂价'],
      利润率: ['单件利润/售价'],
      总成本: ['出厂价*数量'],
      销售额: ['售价*数量', '美元总价*汇率'],
      利润: ['销售额-总成本'],
      美元单价: ['售价/汇率'],
      美元总价: ['销售额/汇率', '美元单价*数量'],
      箱数: ['ceil(数量/每箱装量)'],
      单箱体积: ['长*宽*高/1000000'],
      总体积: ['单箱体积*箱数'],
      运费: ['单件运费*数量', '每箱运费*箱数'],
      单件运费: ['运费/数量'],
      每箱运费: ['运费/箱数'],
      含运费成本: ['出厂价+单件运费'],
      含运费总成本: ['总成本+运费'],
      扣运费后利润: ['利润-运费']
    })
  )
  function businessScope(evaluate) {
    const explicit = new Map()
    const derived = new Map()
    const sources = new Map()
    const resolving = new Set()
    function resolve(key) {
      if (explicit.has(key)) return explicit.get(key)
      if (derived.has(key)) return derived.get(key)
      if (resolving.has(key)) return ''
      resolving.add(key)
      try {
        for (const rule of relations.get(key) || []) {
          let valid = true
          const formula = rule.replace(/[\u4e00-\u9fff]+/g, (dep) => {
            if (!valid) return ''
            const raw = resolve(dep)
            const n = Number(raw)
            if (
              !raw ||
              !Number.isFinite(n) ||
              (positiveInputs.has(dep) && n <= 0) ||
              (dep === '利润率' && n >= 1) ||
              (dep === '加价率' && n <= -1) ||
              (rule.includes('/' + dep) && !n)
            )
              valid = false
            return '(' + raw + ')'
          })
          if (!valid) continue
          const value = evaluate(formula)
          if (value && Number.isFinite(Number(value))) {
            derived.set(key, value)
            return value
          }
        }
        return ''
      } finally {
        resolving.delete(key)
      }
    }
    return {
      assign(name, value) {
        const key = businessNames.get(name)
        if (!key) return
        // Different explicitly assigned aliases may mean different things on an old sheet.
        // Keep both usable verbatim but do not select one silently for other formulas.
        if (!sources.has(key)) sources.set(key, new Map())
        const group = sources.get(key)
        group.set(name, value)
        explicit.set(key, new Set(group.values()).size === 1 ? value : '')
        derived.clear()
      },
      read(name) {
        const key = businessNames.get(name)
        return key ? resolve(key) : ''
      }
    }
  }
  function recalculate(rows, evaluate) {
    const business = businessScope(evaluate)
    const parsed = rows.map((row) => statements(row.expression))
    ratesFor(parsed)
    const vars = new Map()
    for (const [index, row] of rows.entries()) {
      const entries = parsed[index]
      const cache = []
      const values = entries.map(({ definition, value, pair }, slot) => {
        const parts = value.split(/转换为|换算成|转为|转|→|->|\s+to\s+/i)
        let expression = value.replaceAll('％', '%')
        if (pair) expression = conversion(pair, table)
        else if (parts.length === 2) {
          const target = measures.get(parts[1].trim().toLowerCase())
          const left = parts[0].trim()
          const unit = units.find((name) => left.toLowerCase().endsWith(name))
          const source = measures.get(unit)
          if (source || target)
            expression =
              source && target && source.dimension === target.dimension
                ? '(' + left.slice(0, -unit.length) + ')*' + source.factor + '/' + target.factor
                : ''
        }
        expression = expression.replace(/[\p{L}_][\p{L}_0-9]*/gu, (name) => {
          const raw = vars.get(name) || business.read(name)
          return raw ? '(' + raw + ')' : name
        })
        const cached = computedRows.get(row)?.[slot]
        const result =
          cached?.expression === expression && cached.evaluate === evaluate
            ? cached.result
            : expression
              ? evaluate(expression)
              : ''
        cache.push({ expression, evaluate, result })
        if (definition) {
          vars.set(definition[1], result || '!')
          business.assign(definition[1], result)
        }
        let display = result
        const ratio = businessNames.get(definition?.[1] || value)
        if (result && ratioNames.has(ratio)) {
          const percent = evaluate('(' + result + ')*100')
          if (percent)
            display =
              moneyDisplay(percent)
                .replace(/(\.\d*?)0+$/, '$1')
                .replace(/\.$/, '') + '%'
        }
        if (pair && result) {
          display = pair[1].trim()
            ? moneyDisplay(result)
            : moneyDisplay(result, 8)
                .replace(/(\.\d*?)0+$/, '$1')
                .replace(/\.$/, '')
        }
        return display.replace(/\d+/, (digits) => digits.replace(/(\d)(?=(\d{3})+$)/g, '$1,'))
      })
      computedRows.set(row, cache)
      row.result = values.length === 1 ? values[0] : values.map((v) => v || '…').join('；')
    }
  }
  scope.PaperHistory = {
    moveRows,
    moneyDisplay,
    loadRates,
    validTable,
    conversion,
    money,
    guide,
    recalculate,
    extend,
    controller,
    cleanRows,
    matchesPaper,
    get active() {
      return active
    },
    removed: (id) => active?.removed(id)
  }
})(typeof window === 'undefined' ? globalThis : window)
