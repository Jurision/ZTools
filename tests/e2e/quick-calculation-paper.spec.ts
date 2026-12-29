import { expect, test, _electron as electron, type ElectronApplication } from './managed-test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { open } from 'lmdb'
const projectRoot = path.resolve(__dirname, '../..')
const pluginPath = path.join(projectRoot, '.local-work/plugins/calculation-paper-next')

/**
 * Run DOM operations only in the isolated hidden calculation paper view.
 * @param app Source Electron instance.
 * @param script Renderer operation.
 * @returns Renderer result, or null before the plugin view exists.
 */
async function inPaper(app: ElectronApplication, script: string): Promise<any> {
  return app.evaluate(async ({ webContents }, input) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => item.getURL().includes('calculation-paper-next/index.html'))
    return view ? view.executeJavaScript(input) : null
  }, script)
}

test('Enter on a quick calculation continues it as a row of the calculation paper', async () => {
  test.setTimeout(120_000)
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-quick-paper-'))
  const legacyRoot = path.join(dataRoot, 'legacy'),
    devicePath = path.join(dataRoot, 'lmdb/device')
  fs.mkdirSync(legacyRoot, { recursive: true })
  fs.mkdirSync(devicePath, { recursive: true })
  const env = open({ path: devicePath, maxDbs: 6, encoding: 'binary', compression: false })
  const db = env.openDB<string>({ name: 'main', encoding: 'string' })
  db.putSync(
    'ZTOOLS/plugins',
    JSON.stringify({
      _id: 'ZTOOLS/plugins',
      _rev: '1-test',
      data: [
        {
          ...JSON.parse(fs.readFileSync(path.join(pluginPath, 'plugin.json'), 'utf8')),
          path: pluginPath,
          isDevelopment: false,
          storageKind: 'directory'
        }
      ]
    })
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
    await host.evaluate(() => {
      const field = document.querySelector('.search-input') as HTMLInputElement
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        field,
        '200000×1.5'
      )
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const row = host.locator('.quick-calculation')
    await expect(row).toContainText('200000*1.5 = 300,000')
    await expect(row).toContainText('回车进入稿纸')
    // Retry the shortcut until the plugin's regex features have been registered; once the paper
    // opens, the host leaves search view and further key events no longer reach the results.
    await expect
      .poll(
        async () => {
          await host.evaluate(() =>
            document.querySelector('.search-input')?.dispatchEvent(
              new KeyboardEvent('keydown', {
                key: 'Enter',
                bubbles: true,
                cancelable: true
              })
            )
          )
          return inPaper(app!, 'document.querySelectorAll(".calc textarea").length')
        },
        { timeout: 30_000 }
      )
      .toBeGreaterThan(0)
    await expect
      .poll(() =>
        inPaper(
          app!,
          '[...document.querySelectorAll(".calc textarea")].map((item) => item.value).join("|")'
        )
      )
      .toContain('200000*1.5')
    expect(
      await inPaper(
        app!,
        '(()=>{const input=document.querySelector(".calc textarea");input.focus();return getComputedStyle(input.closest(".calc")).boxShadow})()'
      )
    ).not.toBe('none')
    await expect
      .poll(() =>
        inPaper(
          app!,
          '[...document.querySelectorAll(".calc .result")].map((item) => item.textContent.trim()).join("|")'
        )
      )
      .toContain('300,000')
    // Replace the write boundary in this process. Verify the real PNG without touching the clipboard.
    await app.evaluate(({ ipcMain, nativeImage }) => {
      ipcMain.removeAllListeners('copy-image')
      ipcMain.on('copy-image', (event, input) => {
        ;(globalThis as any).paperSize = nativeImage.createFromDataURL(input).getSize()
        event.returnValue = true
      })
    })
    await inPaper(app!, `window.PaperHistory.active.flush();true`)
    const menu = async (label: string): Promise<boolean> =>
      inPaper(
        app!,
        `(()=>{
      const row=document.querySelector('.history-row[aria-current=true]')
      row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))
      const btn=[...document.querySelectorAll('#paper-actions button')].find(x=>x.textContent===${JSON.stringify(label)})
      btn.click()
      return true
    })()`
      )
    await menu('复制整份图片')
    expect(
      await inPaper(
        app!,
        `(()=>{
      document.querySelector('.calc textarea').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))
      const action=[...document.querySelectorAll('#paper-actions button')].find(btn=>btn.textContent==='复制本行图片')
      action?.click()
      return !!action
    })()`
      )
    ).toBe(true)

    await expect.poll(() => app!.evaluate(() => (globalThis as any).paperSize?.width)).toBe(960)
    await menu('锁定稿纸')
    await expect
      .poll(() => inPaper(app!, 'document.querySelector(".calc textarea").readOnly'))
      .toBe(true)
    await menu('复制为新稿')
    await expect
      .poll(() => inPaper(app!, 'document.querySelector(".calc textarea").readOnly'))
      .toBe(false)
    expect(await inPaper(app!, 'document.querySelectorAll(".history-row.locked").length')).toBe(1)
    await expect
      .poll(() => inPaper(app!, 'document.querySelector(".calc .result").textContent'))
      .toContain('300,000')

    const enterFormula = async (index: number, value: string): Promise<void> => {
      await inPaper(
        app!,
        `(()=>{
        const input=document.querySelectorAll('.calc textarea')[${index}]
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(value)})
        input.dispatchEvent(new Event('input',{bubbles:true}))
      })()`
      )
    }
    await enterFormula(0, '数量=3')
    await enterFormula(1, '数量×4')
    await expect
      .poll(() => inPaper(app!, 'document.querySelectorAll(".calc .result")[1].textContent'))
      .toContain('12')
    await enterFormula(0, '数量=6')
    await expect
      .poll(() => inPaper(app!, 'document.querySelectorAll(".calc .result")[1].textContent'))
      .toContain('24')
    expect(
      await inPaper(
        app!,
        `(()=>{
      const rows=['单价 = 2.35','数量=5000','运费=600','单价 × 数量 + 运费','1米转厘米','500克转公斤','1m² → cm²','2 L to ml','1米转克'].map(expression=>({expression}))
      PaperHistory.recalculate(rows,PaperHistory.evaluate)
      const values=rows.map(x=>x.result)
      rows[0].expression='单价=3'
      PaperHistory.recalculate(rows,PaperHistory.evaluate)
      return [...values,rows[3].result]
    })()`
      )
    ).toEqual(['2.35', '5,000', '600', '12,350', '100', '0.5', '10,000', '2,000', '', '15,600'])
    await inPaper(
      app!,
      "localStorage.setItem('paper.fx.ecb.v1',JSON.stringify({base:'EUR',date:new Date().toISOString().slice(0,10),rates:{USD:1.25,CNY:8},checked:Date.now()}))"
    )
    await enterFormula(0, 'usd to cny')
    await enterFormula(1, '单价=5，出厂价=6')
    await inPaper(
      app!,
      "document.querySelectorAll('.calc textarea')[1].dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:13,bubbles:true,cancelable:true}))"
    )
    expect(await inPaper(app!, "document.querySelectorAll('.calc textarea')[2].value")).toBe('')
    await enterFormula(2, '单价*出厂价')
    await enterFormula(3, 'usd cny')
    const results = (): Promise<string> =>
      inPaper(
        app!,
        '[...document.querySelectorAll(".calc .result")].map(el=>el.textContent).join("|")'
      )
    await expect.poll(results).toBe('6.4|5；6|30|6.4|')
    await enterFormula(1, '单价=4, 出厂价=单价+2')
    await expect.poll(results).toBe('6.4|4；6|24|6.4|')
    await inPaper(
      app!,
      "(()=>{const els=document.querySelectorAll('.calc'), grip=els[3].querySelector('.paper-row-grip'), dataTransfer=new DataTransfer();for(const [type,el] of [['dragstart',grip],['dragover',els[1]],['drop',els[1]],['dragend',grip]])el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer,clientY:els[1].getBoundingClientRect().top+1}));})()"
    )
    await expect.poll(results).toBe('6.4|6.4|4；6|24|')
    expect(await inPaper(app!, 'PaperHistory.active.store.current().calcList[1].expression')).toBe(
      'usd cny'
    )
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((win) => win.isVisible())
      )
    ).toBe(false)
  } finally {
    await app?.close()
  }
})
