/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type -- Node tests. */
const test = require('node:test')
const assert = require('node:assert/strict')
const core = require('../calculation-paper-next/core.js')
const { PaperStore } = core

test('sidebar visibility survives reopening and preserves other windows’ saved order', () => {
  const id = 'history/sidebar-order'
  const f = fixture([{ _id: id, orders: {} }])
  assert.equal(f.history.sidebarHidden, false)
  const orders = { days: ['2026/12/03', '2026/12/02'] }
  f.records.set(id, { _id: id, _rev: '3', orders })
  assert.equal(f.history.setSidebarHidden(true), true)
  assert.deepEqual(f.records.get(id).orders, orders)
  const reopened = fixture([...f.records.values()])
  assert.equal(reopened.history.sidebarHidden, true)
  reopened.fail()
  assert.equal(reopened.history.setSidebarHidden(false), false)
  assert.equal(reopened.history.sidebarHidden, true)
  reopened.recover()
  assert.equal(reopened.history.setSidebarHidden(false), true)
  assert.equal(fixture([...reopened.records.values()]).history.sidebarHidden, false)
})
globalThis.PaperCore = core
require('./history.js')
/**
 * Build a detached fake database and original-editor model.
 * @param {Array} initial Fixture documents.
 * @returns {object} Fixture controller and records.
 */
function fixture(initial = []) {
  const records = new Map(initial.map((doc) => [doc._id, structuredClone(doc)]))
  const tombstones = new Map()
  let clock = 1000
  let failed = false
  const removals = []
  const feedback = []
  let tick = 1700000000000
  const db = {
    get: (id) => structuredClone(records.get(id)),
    allDocs: (prefix) =>
      [...records.values()]
        .filter((p) => p._id.startsWith(prefix))
        .map((doc) => structuredClone(doc)),
    put: (doc) => {
      if (
        failed ||
        (records.has(doc._id) && records.get(doc._id)._rev !== doc._rev) ||
        (tombstones.has(doc._id) && doc._rev && tombstones.get(doc._id) !== doc._rev)
      )
        return { ok: false, name: 'conflict' }
      doc._rev = String(Number(doc._rev || 0) + 1)
      records.set(doc._id, structuredClone(doc))
      tombstones.delete(doc._id)
      return { ok: true, rev: doc._rev }
    },
    remove: (doc) => {
      removals.push(structuredClone(doc))
      if (failed || records.get(doc._id)?._rev !== doc._rev) return { ok: false, name: 'conflict' }
      records.delete(doc._id)
      const rev = String(Number(doc._rev) + 1)
      tombstones.set(doc._id, rev)
      return { ok: true, rev }
    }
  }
  const store = new PaperStore(db, () => ++tick)
  const app = {
    state: { calcList: [{ expression: '', result: '' }] },
    setState: (state, callback) => {
      Object.assign(app.state, state)
      callback?.()
    }
  }
  const history = globalThis.PaperHistory.controller(
    app,
    store,
    (rows) => {
      app.state.calcList = rows
    },
    (...args) => feedback.push(args),
    () => clock
  )
  return {
    records,
    store,
    app,
    history,
    removals,
    feedback,
    advance: (milliseconds) => {
      clock += milliseconds
    },
    recover: () => {
      failed = false
    },
    fail: () => {
      failed = true
    }
  }
}
test('direct original row mutations autosave, retain identity and omit computed results', async () => {
  const f = fixture()
  f.app.state.calcList[0] = { expression: '0.1+0.2', result: '0.3', remark: '备注' }
  f.history.capture()
  await new Promise((resolve) => setTimeout(resolve, 550))
  assert.equal(f.records.size, 1)
  const id = f.store.currentId
  assert.deepEqual(f.records.get(id).calcList, [{ expression: '0.1+0.2', remark: '备注' }])
  f.app.state.calcList[0].expression = '4/34'
  assert.equal(f.history.save('原稿'), true)
  assert.equal(f.store.currentId, id)
  assert.equal(f.records.size, 1)
  assert.equal(f.records.get(id).label, '原稿')
})

test('deleting an inactive saved paper preserves the active unsaved edits and autosave', async () => {
  const oldId = 'paper/1500000000000'
  const f = fixture([{ _id: oldId, _rev: '1', label: '旧稿纸', calcList: [{ expression: '2+3' }] }])
  const currentId = f.store.currentId
  f.app.state.calcList[0].expression = '88*2'
  f.history.capture()
  assert.equal(f.history.remove(oldId), true)
  assert.deepEqual(f.removals, [{ _id: oldId, _rev: '1' }])
  assert.equal(f.store.currentId, currentId)
  assert.equal(f.app.state.calcList[0].expression, '88*2')
  await new Promise((resolve) => setTimeout(resolve, 550))
  assert.equal(f.records.has(oldId), false)
  assert.equal(f.records.get(currentId).calcList[0].expression, '88*2')
})

test('deleting the last persisted current paper cancels pending autosave and leaves a usable blank', async () => {
  const f = fixture()
  f.app.state.calcList[0].expression = '1+2'
  assert.equal(f.history.flush(), true)
  const removedId = f.store.currentId
  f.app.state.calcList[0].expression = '3+4'
  f.history.capture()
  assert.equal(f.history.remove(removedId), true)
  assert.notEqual(f.store.currentId, removedId)
  assert.equal(f.store.dirty.has(removedId), false)
  assert.equal(f.app.state.calcList[0].expression, '')
  await new Promise((resolve) => setTimeout(resolve, 550))
  assert.equal(f.records.has(removedId), false)
  assert.equal(f.records.size, 0)
  assert.equal(f.store.papers.length, 1)
  f.app.state.calcList[0].expression = '5+6'
  assert.equal(f.history.flush(), true)
  assert.equal(f.records.get(f.store.currentId).calcList[0].expression, '5+6')
  assert.equal(f.records.has(removedId), false)
  assert.equal(
    new PaperStore(f.store.db).papers.some((paper) => paper._id === removedId),
    false
  )
})

test('deleting an unsaved current paper does not create a record or resurrect it on flush', () => {
  const f = fixture()
  f.app.state.calcList[0].expression = '7+8'
  f.history.capture()
  const id = f.store.currentId
  assert.equal(f.history.remove(id), true)
  assert.equal(f.history.flush(), true)
  assert.equal(f.records.size, 0)
  assert.equal(f.removals.length, 0)
  assert.equal(
    f.store.papers.some((paper) => paper._id === id),
    false
  )
})

test('blur flush during asynchronous editor restoration never saves old rows into the replacement', () => {
  const f = fixture()
  f.app.state.calcList[0].expression = '12345*7'
  f.history.flush()
  const removedId = f.store.currentId
  let pendingRows
  let afterCommit
  f.app.setState = (_state, callback) => {
    afterCommit = callback
  }
  const history = globalThis.PaperHistory.controller(f.app, f.store, (rows) => {
    pendingRows = rows
  })
  assert.equal(history.remove(removedId), true)
  // The native blur handler can flush while React still displays the deleted paper's rows.
  assert.equal(f.app.state.calcList[0].expression, '12345*7')
  assert.equal(history.flush(), true)
  assert.equal(f.records.size, 0)
  assert.equal(f.store.current().calcList[0].expression, '')
  f.app.state.calcList = pendingRows
  afterCommit()
  assert.equal(history.flush(), true)
  assert.equal(f.records.size, 0)
  assert.equal(
    f.store.papers.some((paper) => paper._id === removedId),
    false
  )
})

test('deletion conflicts retain current identity, contents and pending unsaved edits', () => {
  const f = fixture()
  f.app.state.calcList[0].expression = '1+2'
  f.history.flush()
  const id = f.store.currentId
  f.app.state.calcList[0].expression = '99*2'
  f.history.capture()
  f.records.get(id)._rev = 'updated-elsewhere'
  assert.equal(f.history.remove(id), false)
  assert.equal(f.store.currentId, id)
  assert.equal(f.store.dirty.has(id), true)
  assert.equal(f.app.state.calcList[0].expression, '99*2')
  assert.equal(f.records.has(id), true)
  assert.match(f.feedback.at(-1)[0], /删除冲突/)
  assert.equal(f.feedback.at(-1)[1], true)
  assert.equal(f.history.flush(), false)
})

test('thrown deletion errors retain records and report a local failure', () => {
  const id = 'paper/1500000000000'
  const f = fixture([{ _id: id, _rev: '1', calcList: [{ expression: '1+2' }] }])
  f.store.db.remove = () => {
    throw new Error('disk failed')
  }
  assert.equal(f.history.remove(id), false)
  assert.equal(f.records.has(id), true)
  assert.equal(
    f.store.papers.some((paper) => paper._id === id),
    true
  )
  assert.match(f.feedback.at(-1)[0], /删除失败/)
  assert.equal(f.history.remove('missing'), false)
})
test('new and old paper navigation preserves records and reuses blank', () => {
  const f = fixture([
    { _id: 'paper/1500000000000', _rev: '1', label: '已有', calcList: [{ expression: '2+3' }] }
  ])
  f.history.navigate('paper/1500000000000')
  assert.equal(f.app.state.calcList[0].expression, '2+3')
  f.app.state.calcList[0].expression = '2+4'
  assert.equal(f.history.navigate(), true)
  const blankId = f.store.currentId
  f.history.navigate()
  assert.equal(f.store.currentId, blankId)
  assert.equal(f.records.get('paper/1500000000000').calcList[0].expression, '2+4')
  assert.equal(f.records.size, 1)
})
test('failed save blocks navigation and preserves original editor content', () => {
  const f = fixture()
  f.app.state.calcList[0].expression = '300000*1.15'
  const id = f.store.currentId
  f.fail()
  assert.equal(f.history.navigate(), false)
  assert.equal(f.store.currentId, id)
  assert.equal(f.app.state.calcList[0].expression, '300000*1.15')
  assert.equal(f.store.dirty.has(id), true)
})
test('original drawer delete does not resurrect its active record', () => {
  const f = fixture()
  f.app.state.calcList[0].expression = '123'
  f.history.flush()
  const id = f.store.currentId
  f.records.delete(id)
  f.history.removed(id)
  f.history.flush()
  assert.equal(f.records.has(id), false)
  assert.equal(f.app.state.calcList[0].expression, '')
})
test('renaming a brand-new blank paper persists it and new papers stay separate', () => {
  const f = fixture()
  const id = f.store.currentId
  assert.equal(f.history.rename(id, '  报价  '), true)
  assert.equal(f.records.get(id).label, '报价')
  assert.equal(f.history.navigate(), true)
  assert.notEqual(f.store.currentId, id)
  assert.equal(f.store.papers.length, 2)
})
test('renaming a non-current paper keeps the active sheet and its content', () => {
  const f = fixture([
    { _id: 'paper/1500000000000', _rev: '1', label: '旧', calcList: [{ expression: '2+3' }] }
  ])
  f.app.state.calcList[0].expression = '7*8'
  assert.equal(f.history.rename('paper/1500000000000', '月底对账'), true)
  assert.equal(f.records.get('paper/1500000000000').label, '月底对账')
  assert.equal(f.records.get('paper/1500000000000').calcList[0].expression, '2+3')
  assert.equal(f.records.get(f.store.currentId).calcList[0].expression, '7*8')
})
test('an empty rename restores the automatic date title', () => {
  const f = fixture([
    { _id: 'paper/1500000000000', _rev: '1', label: '旧', calcList: [{ expression: '2+3' }] }
  ])
  assert.equal(f.history.rename('paper/1500000000000', '   '), true)
  assert.equal(f.records.get('paper/1500000000000').label, core.defaultTitle(1500000000000))
  assert.equal(f.history.rename('missing', '名字'), false)
})
test('history search matches names, formulas, remarks and local dates, then restores all rows', () => {
  const time = new Date(2026, 10, 4, 6, 21).getTime()
  const id = `paper/${time}`
  const f = fixture([
    {
      _id: id,
      _rev: '1',
      label: '测试 USD',
      calcList: [{ expression: '200000*1.5', remark: '报价备注' }]
    },
    { _id: 'paper/1500000000000', _rev: '1', label: '另一份', calcList: [{ expression: '2+3' }] }
  ])
  for (const text of [
    '测试',
    '  usd ',
    'ＵＳＤ',
    '200000*1.5',
    '报价备注',
    '2026/11/04',
    '2026-11-04',
    '06:21'
  ]) {
    f.history.search(text)
    assert.deepEqual(
      f.history.visiblePapers().map((paper) => paper._id),
      [id],
      text
    )
  }
  f.history.search('完全不匹配')
  assert.deepEqual(f.history.visiblePapers(), [])
  f.history.search('  ')
  assert.deepEqual(f.history.visiblePapers(), f.store.papers)
})
test('search is read-only and includes unsaved active formulas without switching sheets', () => {
  const f = fixture([
    { _id: 'paper/1500000000000', _rev: '1', label: '测试', calcList: [{ expression: '2+3' }] }
  ])
  const activeId = f.store.currentId
  f.app.state.calcList[0] = { expression: '998877*2', remark: '未保存备注' }
  const originalRecords = structuredClone([...f.records.values()])
  const originalPapers = structuredClone(f.store.papers)
  for (const text of ['测试', '未保存备注', '998877*2', '无结果', '']) {
    f.history.search(text)
    const matches = f.history.visiblePapers()
    if (text === '未保存备注' || text === '998877*2') {
      assert.deepEqual(
        matches.map((paper) => paper._id),
        [activeId]
      )
    }
    assert.equal(f.store.currentId, activeId)
    assert.equal(f.app.state.calcList[0].expression, '998877*2')
    assert.deepEqual([...f.records.values()], originalRecords)
    assert.deepEqual(f.store.papers, originalPapers)
    assert.equal(f.store.dirty.size, 0)
  }
  f.history.flush()
  assert.equal(f.records.get(activeId).calcList[0].expression, '998877*2')
})

test('undo immediately restores an inactive paper with the deletion revision and original metadata', () => {
  const id = 'paper/1500000000000'
  const f = fixture([
    {
      _id: id,
      _rev: '1',
      label: '报价',
      createAt: 1500000000000,
      calcList: [{ expression: '2+3', remark: '客户备注' }]
    }
  ])
  const currentId = f.store.currentId
  assert.equal(f.history.remove(id), true)
  assert.equal(f.records.has(id), false)
  assert.equal(
    f.history.visiblePapers().some((paper) => paper._id === id),
    false
  )
  assert.deepEqual(f.history.undoState(), { count: 1, remaining: 2000 })
  assert.equal(f.history.undoRemove(), true)
  assert.equal(f.store.currentId, currentId)
  assert.equal(f.records.get(id)._rev, '3')
  assert.equal(f.records.get(id).label, '报价')
  assert.equal(f.records.get(id).createAt, 1500000000000)
  assert.deepEqual(f.records.get(id).calcList, [{ expression: '2+3', remark: '客户备注' }])
  assert.equal(f.history.undoState().count, 0)
  assert.equal(f.history.undoRemove(), false)
})

test('undo restores the current last paper including live edits before capture and pending autosave', async () => {
  const f = fixture()
  f.app.state.calcList[0].expression = '1+2'
  f.history.flush()
  const id = f.store.currentId
  f.app.state.calcList[0].expression = '3+4'
  f.history.capture()
  f.app.state.calcList[0].expression = '5+6'
  assert.equal(f.history.remove(id), true)
  assert.equal(f.history.undoRemove(), true)
  assert.equal(f.store.currentId, id)
  assert.equal(f.app.state.calcList[0].expression, '5+6')
  assert.equal(f.records.get(id).calcList[0].expression, '5+6')
  await new Promise((resolve) => setTimeout(resolve, 550))
  assert.equal(f.records.size, 1)
  assert.equal(f.history.flush(), true)
  assert.equal(f.records.get(id).calcList[0].expression, '5+6')
})

test('undo restores unsaved content durably without an unnecessary pre-delete save', () => {
  for (const expression of ['7+8']) {
    const f = fixture()
    const id = f.store.currentId
    f.app.state.calcList[0].expression = expression
    assert.equal(f.history.remove(id), true)
    assert.equal(f.history.undoRemove(), true)
    assert.equal(f.store.currentId, id)
    assert.equal(f.app.state.calcList[0].expression, expression)
    assert.equal(f.records.has(id), Boolean(expression))
    assert.equal(f.removals.length, 0)
  }
})

test('consecutive deletions share a renewed deadline and undo restores every snapshot', () => {
  const ids = ['paper/1500000000000', 'paper/1500000000001']
  const f = fixture(ids.map((_id) => ({ _id, _rev: '1', calcList: [{ expression: '2+3' }] })))
  assert.equal(f.history.remove(ids[0]), true)
  f.advance(1500)
  assert.equal(f.history.undoState().remaining, 500)
  assert.equal(f.history.remove(ids[1]), true)
  assert.deepEqual(f.history.undoState(), { count: 2, remaining: 2000 })
  f.advance(1900)
  assert.equal(f.history.undoRemove(), true)
  assert.deepEqual([...f.records.keys()].sort(), ids)
})

test('expiry and reload keep immediate deletion durable even if blur flushes before the deadline', () => {
  const f = fixture()
  f.app.state.calcList[0].expression = '100*2'
  f.history.flush()
  const id = f.store.currentId
  f.history.remove(id)
  assert.equal(f.history.flush(), true)
  const reopened = new PaperStore(f.store.db)
  assert.equal(
    reopened.papers.some((paper) => paper._id === id),
    false
  )
  f.advance(2000)
  assert.deepEqual(f.history.undoState(), { count: 0, remaining: 0 })
  assert.equal(f.history.undoRemove(), false)
  assert.equal(f.records.size, 0)
})

test('undo keeps new editor input and restores the deleted paper only into the history list', () => {
  const f = fixture()
  f.app.state.calcList[0].expression = '1+2'
  f.history.flush()
  const oldId = f.store.currentId
  f.history.remove(oldId)
  const newId = f.store.currentId
  f.app.state.calcList[0].expression = '88*99'
  assert.equal(f.history.undoRemove(), true)
  assert.equal(f.store.currentId, newId)
  assert.equal(f.app.state.calcList[0].expression, '88*99')
  assert.equal(f.records.get(newId).calcList[0].expression, '88*99')
  assert.equal(f.records.get(oldId).calcList[0].expression, '1+2')
})

test('failed undo retains the pending snapshot for retry without overwriting a concurrent revision', () => {
  const id = 'paper/1500000000000'
  const f = fixture([{ _id: id, _rev: '1', calcList: [{ expression: '1+2' }] }])
  f.history.remove(id)
  f.records.set(id, { _id: id, _rev: 'external', calcList: [{ expression: '9+9' }] })
  assert.equal(f.history.undoRemove(), false)
  assert.equal(f.records.get(id).calcList[0].expression, '9+9')
  assert.equal(f.history.undoState().count, 1)
  assert.match(f.feedback.at(-1)[0], /撤回失败/)
  f.records.delete(id)
  assert.equal(f.history.undoRemove(), true)
  assert.equal(f.records.get(id).calcList[0].expression, '1+2')
})

test('partial batch undo reports storage failures and retries only the failed snapshot', () => {
  const ids = ['paper/1500000000000', 'paper/1500000000001']
  const f = fixture(ids.map((_id) => ({ _id, _rev: '1', calcList: [{ expression: '2+3' }] })))
  ids.forEach((id) => f.history.remove(id))
  const put = f.store.db.put
  f.store.db.put = (doc) => {
    if (doc._id === ids[1]) throw new Error('disk unavailable')
    return put(doc)
  }
  assert.equal(f.history.undoRemove(), false)
  assert.equal(f.records.has(ids[0]), true)
  assert.equal(f.records.has(ids[1]), false)
  assert.equal(f.history.undoState().count, 1)
  f.store.db.put = put
  assert.equal(f.history.undoRemove(), true)
  assert.equal(f.store.papers.filter((paper) => paper._id === ids[0]).length, 1)
  assert.equal(f.records.size, 2)
})

test('a storage failure during undo keeps its snapshot retryable until the deadline', () => {
  const id = 'paper/1500000000000'
  const f = fixture([{ _id: id, _rev: '1', calcList: [{ expression: '1+2' }] }])
  f.history.remove(id)
  f.fail()
  assert.equal(f.history.undoRemove(), false)
  assert.equal(f.history.undoState().count, 1)
  assert.equal(f.records.has(id), false)
  f.recover()
  assert.equal(f.history.undoRemove(), true)
  assert.equal(f.records.has(id), true)
})

test('undo also works for a local database whose deletion does not return a tombstone revision', () => {
  const id = 'paper/1500000000000'
  const f = fixture([{ _id: id, _rev: '1', calcList: [{ expression: '1+2' }] }])
  f.store.db.remove = (doc) => {
    f.records.delete(doc._id)
    return { ok: true }
  }
  assert.equal(f.history.remove(id), true)
  assert.equal(f.history.undoRemove(), true)
  assert.equal(f.records.get(id).calcList[0].expression, '1+2')
})

test('an untouched working sheet is not a deletable history record', () => {
  const f = fixture()
  const id = f.store.currentId
  for (let i = 0; i < 3; i++) assert.equal(f.history.remove(id), false)
  assert.equal(f.store.currentId, id)
  assert.equal(f.store.papers.length, 1)
  assert.equal(f.history.undoState().count, 0)
  assert.equal(f.removals.length, 0)
  assert.equal(f.records.size, 0)
  // Naming an otherwise blank sheet makes it a real user record that remains deletable.
  assert.equal(f.history.rename(id, '命名空稿'), true)
  assert.equal(f.history.remove(id), true)
  assert.equal(f.records.size, 0)
  assert.equal(f.history.undoRemove(), true)
  assert.equal(f.records.get(id).label, '命名空稿')
})

test('late callbacks from replaced original rows cannot mutate or focus the new paper', () => {
  const f = fixture()
  const calls = []
  const originalZtools = globalThis.ztools
  globalThis.ztools = { db: f.store.db }
  /**
   * Original row-callback adapter; delegates must not receive stale row identities.
   */
  class Original {
    /**
     * Create fixture original app delegates.
     * @returns {object} Fixture app with event delegates.
     */
    constructor() {
      this.state = { calcList: [{ expression: '', remark: '' }] }
      this.setState = (state, callback) => {
        Object.assign(this.state, state)
        callback?.()
      }
      this.handleRefreshPaper = (rows) => {
        this.state.calcList = rows
      }
      for (const name of [
        'handleExpressionChange',
        'handleExpressionBlur',
        'handleExpressionFocus',
        'handleExpressionKeydown'
      ])
        this[name] = (...args) => calls.push([name, ...args])
    }
  }
  try {
    const Extended = globalThis.PaperHistory.extend(Original)
    const app = new Extended()
    const oldRow = app.state.calcList[0]
    app.history.restore()
    const currentRow = app.state.calcList[0]
    assert.notEqual(oldRow, currentRow)
    for (const name of [
      'handleExpressionChange',
      'handleExpressionBlur',
      'handleExpressionFocus',
      'handleExpressionKeydown'
    ]) {
      app[name](oldRow, { target: { value: '' } })
      assert.equal(calls.length, 0, name + ' must ignore the replaced row')
      app[name](currentRow, { target: { value: '' } })
      assert.equal(calls.length, 1, name + ' must preserve current row behavior')
      calls.length = 0
    }
    app.history.flush()
  } finally {
    globalThis.ztools = originalZtools
  }
})

test('reopening an empty-row record restores an input without rewriting stored history', () => {
  const id = 'paper/1500000000000'
  const f = fixture([{ _id: id, _rev: '1', calcList: [] }])
  assert.equal(f.history.navigate(id), true)
  assert.deepEqual(f.app.state.calcList, [{ expression: '', remark: '' }])
  assert.deepEqual(f.records.get(id).calcList, [])
  f.app.state.calcList[0].expression = '6*7'
  assert.equal(f.history.flush(), true)
  assert.equal(f.records.get(id).calcList[0].expression, '6*7')
})

test('pins survive reload and deletion undo, keep search order and preserve the active sheet', () => {
  const ids = ['paper/1500000000000', 'paper/1600000000000', 'paper/1650000000000']
  const f = fixture(
    ids.map((_id) => ({ _id, _rev: '1', label: '报价', calcList: [{ expression: '1+2' }] }))
  )
  const blank = f.store.currentId
  assert.equal(f.history.togglePin(blank), false)
  assert.equal(f.history.togglePin(ids[1]), true)
  assert.equal(f.history.togglePin(ids[0]), true)
  assert.equal(f.store.currentId, blank)
  f.history.search('报价')
  const order = () => f.history.visiblePapers().map((p) => p._id)
  assert.deepEqual(order(), [ids[1], ids[0], ids[2]])
  const reopened = fixture([...f.records.values()])
  reopened.history.search('报价')
  assert.deepEqual(
    reopened.history.visiblePapers().map((p) => p._id),
    order()
  )
  assert.equal(f.history.remove(ids[0]), true)
  assert.equal(f.history.undoRemove(), true)
  assert.equal(f.records.get(ids[0]).pinned, true)
  assert.deepEqual(order(), [ids[1], ids[0], ids[2]])
  assert.equal(f.history.togglePin(ids[1]), true)
  assert.deepEqual(order(), [ids[0], ids[2], ids[1]])
  assert.equal(f.records.get(ids[1]).pinned, undefined)
})

test('failed pin preserves persisted state and concurrent editor contents', () => {
  const id = 'paper/1500000000000'
  const f = fixture([{ _id: id, _rev: '1', calcList: [{ expression: '1+2' }] }])
  f.fail()
  assert.equal(f.history.togglePin(id), false)
  assert.equal(f.history.visiblePapers().find((p) => p._id === id).pinned, undefined)
  assert.equal(f.records.get(id).pinned, undefined)
  assert.equal(f.feedback.at(-1)[1], true)
  f.recover()
  f.app.state.calcList[0].expression = '7*6'
  assert.equal(f.history.togglePin(id), true)
  assert.equal(f.records.get(f.store.currentId).calcList[0].expression, '7*6')
})

test('day headers and saved sheets can be reordered separately without changing their contents', () => {
  const times = [
    new Date(2023, 9, 1, 8),
    new Date(2023, 9, 1, 12),
    new Date(2023, 9, 1, 17),
    new Date(2023, 9, 2, 10)
  ]
  const docs = times.map((d, i) => ({
    _id: 'paper/' + d.getTime(),
    _rev: '1',
    createAt: d.getTime(),
    label: i === 1 ? 'other' : 'match',
    calcList: [{ expression: String(i) }]
  }))
  const f = fixture(docs)
  const [a, b, c, d] = docs.map((p) => p._id)
  f.history.search('match')
  const [second, first] = [...f.history.visibleGroups().keys()]
  assert.ok(first && second && first !== second)
  assert.equal(f.history.move(first, a, c, false), true)
  assert.equal(f.history.move(first, d, a, true), false)
  assert.equal(f.history.move('days', first, second, false), true)
  assert.deepEqual(
    f.history.visiblePapers().map((p) => p._id),
    [a, c, d]
  )
  const restored = fixture([...f.records.values()])
  assert.deepEqual(
    restored.history
      .visibleGroups()
      .get(first)
      .map((p) => p._id),
    [a, c, b]
  )
  restored.history.search('match')
  assert.deepEqual([...restored.history.visibleGroups().keys()], [first, second])
  assert.equal(restored.history.move(first, a, c, true), true)
  assert.deepEqual(
    restored.history.visiblePapers().map((p) => p._id),
    [c, a, d]
  )
  assert.deepEqual(
    docs,
    docs.map((p) => f.records.get(p._id))
  )
  f.fail()
  assert.equal(f.history.move(first, c, a, false), false)
  assert.deepEqual(
    f.history.visiblePapers().map((p) => p._id),
    [a, c, d]
  )
  assert.equal(f.feedback.at(-1)[1], true)
})

test('pinned papers from different dates form one reorderable section', () => {
  const ids = ['paper/1500000000000', 'paper/1600000000000']
  const f = fixture(
    ids.map((_id) => ({ _id, _rev: '1', pinned: true, calcList: [{ expression: '1' }] }))
  )
  assert.equal(f.history.move('pinned', ids[0], ids[1], false), true)
  assert.deepEqual(
    f.history
      .visibleGroups()
      .get('pinned')
      .map((p) => p._id),
    ids
  )
  assert.equal(f.history.move('days', 'pinned', 'other', false), false)
})

test('new paper clears the query only after current changes have been saved', () => {
  const f = fixture()
  const original = f.store.currentId
  f.app.state.calcList = [{ expression: '17*3', remark: '运费' }]
  f.history.search('运费')
  f.fail()
  assert.equal(f.history.navigate(), false)
  assert.equal(f.history.query, '运费')
  assert.equal(f.store.currentId, original)
  f.recover()
  assert.equal(f.history.navigate(), true)
  assert.equal(f.history.query, '')
  assert.notEqual(f.store.currentId, original)
  assert.equal(f.records.get(original).calcList[0].remark, '运费')
  assert.ok(f.history.visiblePapers().some((p) => p._id === f.store.currentId))
})

test('lock survives reopening and duplication preserves rows without inheriting protection', () => {
  const { history, store, records, app, fail, recover } = fixture()
  const id = store.currentId
  app.state.calcList = [{ expression: '3×4', remark: '测试' }]
  assert.ok(history.toggleLock(id))
  assert.equal(fixture([...records.values()]).store.papers.find((x) => x._id === id).locked, true)
  assert.equal(history.remove(id), false)
  assert.equal(history.rename(id, 'change'), false)
  assert.equal(history.save('change'), false)
  assert.ok(history.duplicate(id))
  assert.notEqual(store.currentId, id)
  assert.ok(!store.current().locked)
  assert.equal(store.current().calcList[0].remark, '测试')
  app.state.calcList[0].expression = '7'
  history.flush()
  assert.equal(records.get(id).calcList[0].expression, '3×4')
  fail()
  assert.equal(history.toggleLock(id), false)
  assert.equal(history.duplicate(id), false)
  recover()
  assert.ok(history.toggleLock(id))
  assert.equal(records.get(id).locked, false)
})

test('unknown editor cannot overwrite a compatible source', () => {
  const { selectSource } = require('../../scripts/local/paper-source.cjs')
  const fail = () => Buffer.from('unrecognized editor')
  require('node:assert/strict').throws(() => selectSource('unknown', 'base', fail), /Unsupported/)
})

test('live revision refresh preserves local edits and follows a remote deletion', () => {
  const { app, store, history, records } = fixture()
  app.state.calcList = [{ expression: '1+1' }, { expression: '' }]
  assert.ok(history.flush())
  const id = store.currentId
  const next = structuredClone(records.get(id))
  next._rev = '2-remote'
  next.calcList[0].expression = '3+4'
  records.set(id, next)
  assert.ok(history.sync())
  assert.equal(app.state.calcList[0].expression, '3+4')
  app.state.calcList[0].expression = '5'
  records.delete(id)
  assert.equal(history.sync(), false)
  app.state.calcList[0].expression = '3+4'
  assert.ok(history.sync())
  assert.notEqual(store.currentId, id)
})

test('reference FX never sends a formula and rejects malformed or stale data', async () => {
  const api = globalThis.PaperHistory
  const now = Date.UTC(2026, 11, 28)
  const rates = { USD: 1.25, CNY: 8 }
  const data = { base: 'EUR', date: '2026-12-24', rates }
  const table = await api.loadRates(async (url, options) => {
    assert.equal(url, 'https://api.frankfurter.dev/v1/latest')
    assert.equal(options.body, undefined)
    assert.equal(options.credentials, 'omit')
    return { ok: true, json: async () => data }
  }, now)
  assert.equal(api.conversion('100 USD to CNY'.match(api.money), table), '(100)*8/1.25')
  assert.equal(api.conversion('单价×数量 USD 转 RMB'.match(api.money), table), '(单价×数量)*8/1.25')
  assert.equal(api.conversion('500 eur to USD'.match(api.money), table), '(500)*1.25/1')
  assert.equal(api.conversion('1 USD to ZZZ'.match(api.money), table), '')
  assert.equal(api.validTable(data, now + 9 * 86400000), false)
  assert.equal(api.validTable({ ...data, rates: { ...rates, USD: 0 } }, now), false)
  await assert.rejects(api.loadRates(async () => ({ ok: false }), now))
  assert.equal(api.money.test('2 kg to g'), false)
})

test('FX rounds decimal amounts without changing the ordinary calculator', () => {
  const display = globalThis.PaperHistory.moneyDisplay
  assert.equal(display('1.005'), '1.01')
  assert.equal(display('-999.999'), '-1000.00')
  assert.equal(display(''), '')
})

test('implicit unit amount and insertion between rows', () => {
  const api = globalThis.PaperHistory
  for (const text of ['usd to cny', 'USD CNY', 'Usd   rmb', 'usd→CNY']) {
    assert.equal(
      api.conversion(text.match(api.money), { rates: { USD: 1.25, CNY: 8 } }),
      '(1)*8/1.25'
    )
  }
  assert.equal('USDCNY'.match(api.money), null)
  const rows = ['a', 'b', 'c', 'd', ''].map((expression) => ({ expression, remark: expression }))
  const moved = api.moveRows(rows, rows[3], rows[1], false)
  assert.equal(moved.map((x) => x.remark).join(''), 'adbc')
  assert.deepEqual(api.moveRows(moved, rows[3], rows[2], true), rows)
  assert.deepEqual(api.moveRows(moved, rows[3], rows[4], true), rows)
  assert.equal(api.moveRows(rows, rows[4], rows[1], false), rows)
})

test('business fallback is scoped, follows row order and invalidates after reassignment', () => {
  const api = globalThis.PaperHistory
  const rows = [
    '利润',
    '成本单价=5，单价=6，数量=10',
    '利润',
    '数量=2',
    '利润',
    '数量=',
    '利润'
  ].map((expression) => ({ expression }))
  const calc = (s) =>
    ({
      '(5)*(10)': '50',
      '(6)*(10)': '60',
      '(60)-(50)': '10',
      '(5)*(2)': '10',
      '(6)*(2)': '12',
      '(12)-(10)': '2'
    })[s] || (/^\(?\d+\)?$/.test(s) ? s.replace(/[()]/g, '') : '')
  api.recalculate(rows, calc)
  assert.deepEqual(
    rows.map((r) => r.result),
    ['', '5；6；10', '10', '2', '2', '', '']
  )
  rows.splice(1, 1)
  api.recalculate(rows, calc)
  assert.equal(rows[1].result, '')
})

test('names keep exact custom values and unresolved inputs cannot invent rates or fees', () => {
  const rows = [
    '售价=6，单价=5',
    '售价',
    '单价',
    '美元单价',
    '含运费成本',
    '扣运费后利润',
    '汇率=0',
    '美元单价'
  ].map((expression) => ({ expression }))
  globalThis.PaperHistory.recalculate(rows, (s) =>
    /^\(?\d+\)?$/.test(s) ? s.replace(/[()]/g, '') : ''
  )
  assert.deepEqual(
    rows.map((r) => r.result),
    ['6；5', '6', '5', '', '', '', '0', '']
  )
})
