import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { open } from 'lmdb'
import { calculateQuickExpression } from '../../src/shared/quickCalculation'
const projectRoot = path.resolve(__dirname, '../..')
const pluginRoot = path.join(projectRoot, '.local-work/plugins')
/**
 * Run DOM operations only in an isolated hidden plugin view.
 * @param app Source Electron instance.
 * @param name Fixture plugin name.
 * @param script Renderer operation.
 * @returns Renderer result.
 */
async function inPlugin(app: ElectronApplication, name: string, script: string): Promise<any> {
  return app.evaluate(
    async ({ webContents }, input) => {
      const view = webContents
        .getAllWebContents()
        .find((item) => item.getURL().includes(input.name + '/index.html'))
      return view ? view.executeJavaScript(input.script) : null
    },
    { name, script }
  )
}
/**
 * Exercise original React textarea input without desktop input.
 * @param app Isolated source instance.
 * @param name Fixture plugin name.
 * @param expression Formula to enter.
 * @returns Completes after event dispatch.
 */
async function enterFormula(
  app: ElectronApplication,
  name: string,
  expression: string
): Promise<void> {
  await inPlugin(
    app,
    name,
    `(()=>{const input=document.querySelector('.calc textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(expression)});input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));return true})()`
  )
}
// eslint-disable-next-line no-empty-pattern -- Source Electron needs testInfo but no browser fixtures.
test('original calculator behavior is preserved with chronological saving in a hidden host', async ({}, testInfo) => {
  test.setTimeout(120_000)
  const names = ['calculation-paper-baseline', 'calculation-paper-next']
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-history-acceptance-'))
  const legacyRoot = path.join(dataRoot, 'legacy'),
    devicePath = path.join(dataRoot, 'lmdb/device')
  fs.mkdirSync(legacyRoot, { recursive: true })
  fs.mkdirSync(devicePath, { recursive: true })
  const env = open({ path: devicePath, maxDbs: 6, encoding: 'binary', compression: false })
  const db = env.openDB<string>({ name: 'main', encoding: 'string' })
  const plugins = names.map((name) => ({
    ...JSON.parse(fs.readFileSync(path.join(pluginRoot, name, 'plugin.json'), 'utf8')),
    path: path.join(pluginRoot, name),
    isDevelopment: false,
    storageKind: 'directory'
  }))
  db.putSync(
    'ZTOOLS/plugins',
    JSON.stringify({ _id: 'ZTOOLS/plugins', _rev: '1-test', data: plugins })
  )
  env.close()
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] =>
            Boolean(entry[1])
          )
        ),
        ZTOOLS_E2E: '1',
        ZTOOLS_BACKGROUND_TEST: '1',
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    // Keep the real plugin inventory, independently of the host PC's cold application scan.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('get-apps')
      ipcMain.handle('get-apps', () => [])
    })
    await host.reload()
    await expect(host.locator('.search-input')).toBeAttached()
    await host.locator('.search-input').fill('计算稿纸')
    await expect(host.locator('.app-item, .list-item').filter({ hasText: '计算稿纸' })).toHaveCount(
      0
    )
    await host.locator('.search-input').fill('> 计算稿纸')
    await expect(
      host.locator('.app-item, .list-item').filter({ hasText: '计算稿纸' }).first()
    ).toBeVisible({ timeout: 30_000 })
    const expressions = ['200000*1.5', '4/34', '30*1.15', '0.1+0.2', '(3+4)×2', '12÷3×2', '100÷8'],
      baseline: string[] = []
    for (const name of names) {
      await host.evaluate(
        async (target) =>
          (window as any).ztools.launch({
            path: target,
            type: 'plugin',
            featureCode: 'calc',
            name: '计算稿纸'
          }),
        path.join(pluginRoot, name)
      )
      await expect
        .poll(() => inPlugin(app!, name, 'document.querySelectorAll(".calc textarea").length'))
        .toBeGreaterThan(0)
      for (const [index, expression] of expressions.entries()) {
        const quick = calculateQuickExpression(expression)
        expect(quick).not.toBeNull()
        // Feed supported ASCII operators to the untouched original editor, then compare its output.
        const normalized = expression.replace(/×/g, '*').replace(/÷/g, '/')
        expect(quick!.expression).toBe(normalized)
        const input = name === names[0] ? normalized : expression
        await enterFormula(app, name, input)
        await expect
          .poll(() => inPlugin(app!, name, 'document.querySelector(".calc textarea").value'))
          .toBe(input)
        await expect
          .poll(() =>
            inPlugin(app!, name, 'document.querySelector(".calc .result")?.textContent.trim()')
          )
          .toBe(quick!.result)
        const result = await inPlugin(
          app,
          name,
          'document.querySelector(".calc .result").textContent.trim()'
        )
        if (name === names[0]) baseline.push(result)
        else expect(result).toBe(baseline[index])
        expect(quick!.copyText).toBe(result.replace(/,/g, ''))
      }
    }
    expect(baseline).toEqual([
      '300,000',
      '0.11764705882352941176470588235294',
      '34.5',
      '0.3',
      '14',
      '8',
      '12.5'
    ])
    const name = names[1]
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelector("#history-status").textContent'))
      .toContain('已自动保存')
    const firstId = await inPlugin(app, name, 'window.PaperHistory.active.store.currentId')
    await inPlugin(app, name, 'document.querySelector("#history-new").click()')
    await enterFormula(app, name, '783450')
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelector("#history-status").textContent'))
      .toContain('已自动保存')
    // Numeric-only unnamed papers keep the same time label before and during a content search.
    const currentRow = '.history-item[aria-current="true"]'
    const timeLabel = await inPlugin(
      app,
      name,
      `document.querySelector('${currentRow}').textContent`
    )
    expect(timeLabel).toMatch(/^\d{2}:\d{2}$/)
    await host.locator('.search-input').fill('783450')
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelectorAll(".history-item").length'))
      .toBe(1)
    expect(await inPlugin(app, name, `document.querySelector('${currentRow}').textContent`)).toBe(
      timeLabel
    )
    await host.locator('.search-input').fill('')
    await inPlugin(app, name, `window.PaperHistory.active.navigate(${JSON.stringify(firstId)})`)
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelector(".calc textarea").value'))
      .toBe('100÷8')
    await expect
      .poll(() =>
        inPlugin(app!, name, 'document.querySelector(".calc .result").textContent.trim()')
      )
      .toBe('12.5')
    await enterFormula(app, name, '128*3+61')
    await inPlugin(app, name, 'window.dispatchEvent(new Event("blur")); true')
    const records = await inPlugin(app, name, 'window.ztools.db.allDocs("paper/")')
    expect(records).toHaveLength(2)
    expect(records.find((doc: any) => doc._id === firstId).calcList[0].expression).toBe('128*3+61')
    // Exercise the sidebar's native drag event handlers without directing the desktop mouse.
    const movedIds = await inPlugin(
      app,
      name,
      `(() => {
      const items = [...document.querySelectorAll('.history-day .history-item[draggable="true"]')]
      const [newer, older] = items
      const transfer = new DataTransfer()
      const fire = (node, type) => node.dispatchEvent(new DragEvent(type,{ bubbles:true,cancelable:true,dataTransfer:transfer,clientY:newer.getBoundingClientRect().top + 1 }))
      fire(older,'dragstart')
      fire(newer,'dragover')
      fire(newer,'drop')
      return [older.dataset.id,newer.dataset.id]
    })()`
    )
    expect(
      await inPlugin(
        app,
        name,
        "[...document.querySelectorAll('.history-item[draggable=true]')].map(n=>n.dataset.id)"
      )
    ).toEqual(movedIds)
    // Collapsing frees the sidebar width; reopening the plugin restores the saved choice.
    const editorWidth =
      'Math.round(document.querySelector(".normal").getBoundingClientRect().width)'
    const expandedWidth = await inPlugin(app, name, editorWidth)
    await inPlugin(app, name, 'document.querySelector("#history-toggle").click()')
    expect(await inPlugin(app, name, editorWidth)).toBe(expandedWidth + 166)
    await inPlugin(app, name, 'location.reload(); true')
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelectorAll(".history-item").length'))
      .toBe(3)
    expect(await inPlugin(app, name, 'document.querySelector("#paper-history").hidden')).toBe(true)
    expect(await inPlugin(app, name, editorWidth)).toBe(expandedWidth + 166)
    await inPlugin(app, name, 'document.querySelector("#history-toggle").click()')
    expect(await inPlugin(app, name, editorWidth)).toBe(expandedWidth)
    expect(
      await inPlugin(
        app,
        name,
        "[...document.querySelectorAll('.history-item[draggable=true]')].map(n=>n.dataset.id)"
      )
    ).toEqual(movedIds)
    expect(
      await inPlugin(
        app,
        name,
        `(() => {
      const day = document.querySelector('.history-day')
      const heading = day.querySelector('summary')
      const wasOpen = day.open
      heading.click()
      const closed = !day.open
      heading.click()
      const style = getComputedStyle(heading)
      const line = getComputedStyle(heading, '::after')
      return [wasOpen,closed,day.open,Math.round(day.querySelector('.history-item').getBoundingClientRect().height),
        style.fontSize, style.fontWeight, style.color !== getComputedStyle(day.querySelector('.history-item')).color,
        line.borderTopStyle === 'solid' && parseFloat(line.borderTopWidth) > 0 && parseFloat(line.borderTopWidth) <= 1]
    })()`
      )
    ).toEqual([true, true, true, 40, '11px', '400', true, true])
    await inPlugin(app, name, `window.PaperHistory.active.navigate(${JSON.stringify(firstId)})`)
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelector(".calc .result")?.textContent'))
      .toContain('445')
    await inPlugin(
      app,
      name,
      'window.PaperHistory.active.app.handleRefreshPaper([{expression:"200000*1.5"},{expression:"4/34"},{expression:"30*1.15"}]); true'
    )
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelectorAll(".calc .result").length'))
      .toBeGreaterThanOrEqual(3)
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelector("#history-status").textContent'))
      .toContain('已自动保存')
    // Screenshots require explicit consent for this run; normal verification uses DOM assertions.
    if (process.env.ZTOOLS_ALLOW_TEST_SCREENSHOTS === '1') {
      const png = await app.evaluate(async ({ webContents }) => {
        const view = webContents
          .getAllWebContents()
          .find((item) => item.getURL().includes('calculation-paper-next/index.html'))!
        return (await view.capturePage()).toPNG().toString('base64')
      })
      fs.writeFileSync(
        testInfo.outputPath('original-paper-history.png'),
        Buffer.from(png, 'base64')
      )
    }
    // Search uses actual host inputs and IPC, never a direct call to the filtering method.
    await inPlugin(
      app,
      name,
      `window.PaperHistory.active.rename(${JSON.stringify(firstId)}, '测试 USD'); window.PaperHistory.active.app.handleRefreshPaper([{expression:'200000*1.5',remark:'报价备注'}]); true`
    )
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelector("#history-status").textContent'))
      .toContain('已自动保存')
    const namedRow = `document.querySelector('.history-item[data-id="${firstId}"]')`
    expect(await inPlugin(app, name, `${namedRow}.querySelector('span').textContent`)).toBe(
      '测试 USD'
    )
    expect(await inPlugin(app, name, `${namedRow}.querySelector('small').textContent`)).toMatch(
      /^\d{2}:\d{2}$/
    )
    const pin = `${namedRow}.closest('.history-row').querySelector('.history-pin')`
    await inPlugin(app, name, `${pin}.click(); true`)
    expect(await inPlugin(app, name, "document.querySelector('.history-item').dataset.id")).toBe(
      firstId
    )
    expect(await inPlugin(app, name, `${pin}.getAttribute('aria-pressed')`)).toBe('true')
    await inPlugin(app, name, `${pin}.click(); true`)
    expect(
      await inPlugin(app, name, "document.querySelector('.history-item').dataset.id")
    ).not.toBe(firstId)
    const persistedBeforeSearch = await inPlugin(app, name, 'window.ztools.db.allDocs("paper/")')
    await inPlugin(
      app,
      name,
      `${namedRow}.closest('details').querySelector('summary').click();true`
    )
    expect(await inPlugin(app, name, `${namedRow}.closest('details').open`)).toBe(false)
    await host.locator('.search-input').fill('测试')
    await expect
      .poll(() =>
        inPlugin(
          app!,
          name,
          'Array.from(document.querySelectorAll(".history-item")).map(item=>item.dataset.id)'
        )
      )
      .toEqual([firstId])
    expect(await inPlugin(app, name, `${namedRow}.closest('details').open`)).toBe(true)
    await host.locator('.search-input').fill('')
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelectorAll(".history-item").length'))
      .toBe(3)
    expect(await inPlugin(app, name, `${namedRow}.closest('details').open`)).toBe(false)
    await inPlugin(
      app,
      name,
      `${namedRow}.closest('details').querySelector('summary').click();true`
    )
    // Background mode intentionally rejects detached windows; test the real main-host bridge.
    for (const text of ['测试', 'usd', '200000*1.5', '报价备注']) {
      await host.locator('.search-input').fill(text)
      await expect
        .poll(() =>
          inPlugin(
            app!,
            name,
            'Array.from(document.querySelectorAll(".history-item")).map(item=>item.dataset.id)'
          )
        )
        .toEqual([firstId])
    }
    const creationDate = await inPlugin(
      app,
      name,
      `new Date(window.PaperHistory.active.store.current().createAt).toLocaleDateString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'})`
    )
    await host.locator('.search-input').fill(creationDate)
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelectorAll(".history-item").length'))
      .toBe(3)
    await host.locator('.search-input').fill('不存在的测试稿纸')
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelector("#history-empty")?.textContent'))
      .toBe('没有匹配的稿纸，清空搜索可查看全部')
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelectorAll(".history-item").length'))
      .toBe(0)
    expect(await inPlugin(app, name, 'window.PaperHistory.active.store.currentId')).toBe(firstId)
    expect(await inPlugin(app, name, 'document.querySelector(".calc textarea").value')).toBe(
      '200000*1.5'
    )
    await host.locator('.search-input').fill('')
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelectorAll(".history-item").length'))
      .toBe(3)
    expect(await inPlugin(app, name, 'window.ztools.db.allDocs("paper/")')).toEqual(
      persistedBeforeSearch
    )
    // Use the host sub-input and both create entry points with the destination date folded.
    for (const trigger of [
      "document.querySelector('#history-new').click()",
      "window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyN',ctrlKey:true,bubbles:true}))"
    ]) {
      await inPlugin(
        app,
        name,
        `${namedRow}.closest('details').querySelector('summary').click();true`
      )
      await host.locator('.search-input').fill('报价备注')
      await expect
        .poll(() => inPlugin(app!, name, 'document.querySelectorAll(".history-item").length'))
        .toBe(1)
      await expect
        .poll(() => inPlugin(app!, name, `${namedRow}.querySelector('small').textContent`))
        .toMatch(/^\d{2}:\d{2}$/)
      expect(await inPlugin(app, name, `${namedRow}.querySelector('span').textContent`)).toBe(
        '测试 USD'
      )
      await inPlugin(
        app,
        name,
        `document.querySelector('#history-list').style.maxHeight='78px'; ${trigger};true`
      )
      await expect(host.locator('.search-input')).toHaveValue('')
      await expect
        .poll(() =>
          inPlugin(
            app!,
            name,
            `(() => {
        const list = document.querySelector('#history-list')
        const item = list.querySelector('.history-item[aria-current="true"]')
        const bounds = list.getBoundingClientRect(), row = item?.getBoundingClientRect()
        return [item?.textContent, item?.closest('details').open, row && row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1, document.activeElement?.matches('.calc textarea')]
      })()`
          )
        )
        .toEqual(['空白稿纸', true, true, true])
      await inPlugin(
        app,
        name,
        `document.querySelector('#history-list').style.maxHeight='';window.PaperHistory.active.navigate(${JSON.stringify(firstId)}); true`
      )
    }
    // All destructive steps below touch only the temporary profile seeded by this test.
    const deleteTarget = persistedBeforeSearch.find((doc: any) => doc._id !== firstId)._id
    const targetRow = `Array.from(document.querySelectorAll('.history-item')).find(item=>item.dataset.id===${JSON.stringify(deleteTarget)}).closest('.history-row')`
    await inPlugin(app, name, `${targetRow}.querySelector('.history-delete').click(); true`)
    expect(
      await inPlugin(app, name, 'window.ztools.db.allDocs("paper/").map(doc=>doc._id)')
    ).toEqual([firstId])
    expect(
      await inPlugin(app, name, 'document.querySelectorAll(".history-delete-confirmation").length')
    ).toBe(0)
    expect(
      await inPlugin(app, name, 'document.querySelector("#history-delete-toast").hidden')
    ).toBe(false)
    expect(
      await inPlugin(app, name, 'document.querySelector("#history-delete-toast").textContent')
    ).toContain('2 秒')
    expect(
      await inPlugin(
        app,
        name,
        `Array.from(document.querySelectorAll('.history-item')).some(item=>item.dataset.id===${JSON.stringify(deleteTarget)})`
      )
    ).toBe(false)
    await inPlugin(app, name, 'document.querySelector("#history-delete-undo").click(); true')
    expect(
      await inPlugin(app, name, 'window.ztools.db.allDocs("paper/").map(doc=>doc._id).sort()')
    ).toEqual(persistedBeforeSearch.map((doc: any) => doc._id).sort())
    expect(
      await inPlugin(app, name, 'document.querySelector("#history-delete-toast").hidden')
    ).toBe(true)
    await inPlugin(app, name, `${targetRow}.querySelector('.history-delete').click(); true`)
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelector("#history-delete-toast").hidden'))
      .toBe(true)
    expect(
      await inPlugin(app, name, 'window.ztools.db.allDocs("paper/").map(doc=>doc._id)')
    ).toEqual([firstId])
    expect(await inPlugin(app, name, 'window.PaperHistory.active.store.currentId')).toBe(firstId)
    expect(await inPlugin(app, name, 'document.querySelector(".calc textarea").value')).toBe(
      '200000*1.5'
    )
    // Delete the active record while its latest edit is awaiting the 500 ms autosave.
    await enterFormula(app, name, '7654*3')
    await inPlugin(
      app,
      name,
      `document.querySelector('.history-row[aria-current="true"] .history-delete').click(); true`
    )
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelector(".calc textarea").value'))
      .toBe('')
    await inPlugin(app, name, 'document.querySelector("#history-delete-undo").click(); true')
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelector(".calc textarea").value'))
      .toBe('7654*3')
    expect(
      await inPlugin(app, name, 'window.ztools.db.allDocs("paper/")[0].calcList[0].expression')
    ).toBe('7654*3')
    await inPlugin(
      app,
      name,
      `document.querySelector('.history-row[aria-current="true"] .history-delete').click(); true`
    )
    await host.waitForTimeout(600)
    expect(await inPlugin(app, name, 'window.ztools.db.allDocs("paper/")')).toEqual([])
    await inPlugin(app, name, 'location.reload(); true')
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelectorAll(".history-item").length'))
      .toBe(1)
    expect(await inPlugin(app, name, 'window.ztools.db.allDocs("paper/")')).toEqual([])
    await enterFormula(app, name, '6*7')
    await expect
      .poll(() =>
        inPlugin(app!, name, 'window.ztools.db.allDocs("paper/")[0]?.calcList[0]?.expression')
      )
      .toBe('6*7')
    // Keep real DOM focus on the old blank row while its paper is deleted/replaced.
    // A delayed original blur must never remove the replacement page's input row.
    await inPlugin(
      app,
      name,
      `(() => {
      window.__paperErrors = [];
      window.addEventListener('error', event => window.__paperErrors.push(event.message));
      const input = Array.from(document.querySelectorAll('.calc textarea')).at(-1);
      input.focus();
      const history = window.PaperHistory.active;
      window.__deletedPaperRow = history.app.state.calcList.at(-1);
      document.querySelector('.history-row[aria-current="true"] .history-delete').click();
      return true;
    })()`
    )
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelectorAll(".calc textarea").length'))
      .toBe(1)
    await inPlugin(
      app,
      name,
      `window.PaperHistory.active.app.handleExpressionBlur(window.__deletedPaperRow, {target:{value:''}}); true`
    )
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelectorAll(".calc textarea").length'))
      .toBe(1)
    expect(await inPlugin(app, name, 'window.__paperErrors')).toEqual([])
    expect(
      await inPlugin(app, name, 'document.querySelector(".history-item").textContent')
    ).toContain('空白稿纸')
    expect(await inPlugin(app, name, 'document.querySelectorAll(".history-delete").length')).toBe(0)
    // Normal blur of the current last empty line is still handled by the original editor.
    await inPlugin(
      app,
      name,
      `(() => {
      const editor = window.PaperHistory.active.app;
      editor.handleExpressionBlur(editor.state.calcList[0], {target:{value:''}});
      return true;
    })()`
    )
    expect(await inPlugin(app, name, 'document.querySelectorAll(".calc textarea").length')).toBe(1)
    const emptyId = await inPlugin(app, name, 'window.PaperHistory.active.store.currentId')
    await inPlugin(app, name, 'document.querySelector("#history-new").click(); true')
    expect(await inPlugin(app, name, 'window.PaperHistory.active.store.currentId')).toBe(emptyId)

    await enterFormula(app, name, '9*9')
    await expect
      .poll(() =>
        inPlugin(app!, name, 'document.querySelector(".calc .result")?.textContent.trim()')
      )
      .toBe('81')
    await inPlugin(app, name, 'document.querySelector("#history-toggle").click()')
    // A programmatic click on a hidden button would pass; hit-test the on-screen plus first.
    expect(
      await inPlugin(
        app,
        name,
        `(() => {
      const b = document.querySelector('#history-new')
      const r = b.getBoundingClientRect()
      return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })()`
      )
    ).toBe(true)
    await inPlugin(app, name, 'document.querySelector("#history-new").click()')
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelector(".calc textarea").value'))
      .toBe('')
    expect(await inPlugin(app, name, 'window.PaperHistory.active.store.currentId')).not.toBe(
      emptyId
    )
    expect(
      await inPlugin(
        app,
        name,
        `window.ztools.db.get(${JSON.stringify(emptyId)}).calcList[0].expression`
      )
    ).toBe('9*9')
    await enterFormula(app, name, '12÷3')
    await inPlugin(
      app,
      name,
      "window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyN',ctrlKey:true,bubbles:true}))"
    )
    await expect
      .poll(() => inPlugin(app!, name, 'document.querySelector(".calc textarea").value'))
      .toBe('')
    expect(await inPlugin(app, name, 'document.querySelector("#paper-history").hidden')).toBe(true)
    await inPlugin(app, name, 'document.querySelector("#history-toggle").click()')
    expect(
      await inPlugin(app, name, 'document.querySelectorAll("#paper-history #history-new").length')
    ).toBe(1)
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((win) => win.isVisible())
      )
    ).toBe(false)
  } finally {
    await app?.close()
  }
})
