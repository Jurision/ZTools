import { expect, test, _electron as electron, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const projectRoot = path.resolve(__dirname, '../..')
test.use({ screenshot: 'off', trace: 'off' })

/**
 * Change only the hidden renderer input through DOM events, without desktop focus or typing.
 * @param page Isolated host renderer.
 * @param text Search text.
 * @returns Resolves after the input event is dispatched.
 */
async function input(page: Page, text: string): Promise<void> {
  await page.evaluate((value) => {
    const field = document.querySelector('.search-input') as HTMLInputElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }, text)
}

/**
 * Dispatch a synthetic key inside the hidden renderer, never at the operating-system level.
 * @param page Isolated host renderer.
 * @param key Key name.
 * @param modifiers Optional shortcut modifiers.
 * @returns Resolves after DOM dispatch.
 */
async function key(
  page: Page,
  key: string,
  modifiers: { ctrlKey?: boolean; shiftKey?: boolean } = {}
): Promise<void> {
  await page.evaluate(
    (event) => {
      document
        .querySelector('.search-input')!
        .dispatchEvent(new KeyboardEvent('keydown', { ...event, bubbles: true, cancelable: true }))
    },
    { key, ...modifiers }
  )
}

test('home title cycles independent row limits and works even without any history', async () => {
  test.setTimeout(90000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-home-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  await fs.mkdir(legacyRoot)
  const app = await electron.launch({
    args: [projectRoot],
    cwd: projectRoot,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => Boolean(entry[1]))
      ),
      ZTOOLS_E2E: '1',
      ZTOOLS_BACKGROUND_TEST: '1',
      ZTOOLS_DATA_ROOT: dataRoot,
      ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
      ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
    }
  })
  try {
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    const fixtures = Array.from({ length: 32 }, (_, i) => ({
      name: 'Sample ' + i,
      path: 'C:/Fixture/App' + i + '.exe',
      installedAtMs: Date.now() - 1000 + i,
      aliases: ['Alias ' + i],
      previousLaunchPaths: i === 0 ? ['C:/Retired/old.lnk'] : []
    }))
    await app.evaluate(({ ipcMain }, apps) => {
      ipcMain.removeHandler('get-apps')
      ipcMain.handle('get-apps', () => [
        ...apps,
        {
          name: 'Recently updated',
          path: 'D:/Fixtures/Patch.exe',
          installActivity: { updated: Date.now() - 100, from: '4.0', version: '4.1' }
        },
        {
          name: 'Earlier install',
          path: 'D:/Fixtures/Older.exe',
          installActivity: { detected: Date.now() - 45 * 86400000 }
        },
        {
          name: 'Maintenance',
          path: 'D:/Fixtures/Uninstall.exe',
          installActivity: { detected: Date.now() - 100 }
        },
        {
          name: '配置工具',
          targetProductName: 'Sample Suite',
          path: 'C:/Fixture/Tool.exe',
          installedAtMs: Date.now() - 1
        }
      ])
      // Fake every launch, including an accidental click after dragging.
      const launches: unknown[] = []
      ipcMain.removeHandler('launch')
      ipcMain.handle('launch', (_, options) => {
        launches.push({ name: options.name, clicked: options.appClick })
      })
      ;(globalThis as any).fixtureLaunches = launches
      // Leave the real stats IPC intact. The production statistics table contains plugins only.
    }, fixtures)
    await host.evaluate(async () => {
      await window.ztools.dbPut('settings-general', {
        searchMode: 'aggregate',
        recentRows: 3,
        installedRows: 1,
        frequentRows: 2,
        searchSources: { hiddenApplicationPaths: ['C:/Fixture/App31.exe'] }
      })
    })
    await host.reload()
    const title = host.locator('.mode-title')
    const grid = host.locator('.collapsible-section').filter({ has: title })
    const items = grid.locator('.app-item')
    await expect(title).toHaveText('最近使用')
    await expect(items).toHaveCount(0)
    await title.dispatchEvent('click')
    await expect(title).toHaveText('最新安装')
    await expect(items).toHaveCount(9)
    await expect(items.first()).toHaveAttribute('title', 'Sample 30')
    /**
     * Read only the hidden test process's fake launches.
     * @returns Simulated launches in click or keyboard order.
     */
    const launches = (): Promise<unknown[]> =>
      app.evaluate(() => (globalThis as any).fixtureLaunches)
    const strip = grid.locator('.home-strip')
    const bounds = (await strip.boundingBox())!
    const x = bounds.x + bounds.width * 0.72
    const y = bounds.y + 25
    const pitch = bounds.width / 9
    // Use only the hidden renderer's input queue. No desktop events or screen capture.
    await host.mouse.move(x, y)
    await host.mouse.down()
    await host.mouse.move(x - 17, y, { steps: 3 })
    await expect
      .poll(async () => Math.round((await items.first().boundingBox())!.x - bounds.x))
      .toBe(-17)
    await host.mouse.move(x - 1.35 * pitch, y, { steps: 6 })
    await host.waitForTimeout(100)
    await host.mouse.up()
    await host.waitForTimeout(200)
    await expect(items.first()).toHaveAttribute('title', 'Sample 29')
    expect(Math.abs((await items.first().boundingBox())!.x - bounds.x + 0.35 * pitch)).toBeLessThan(
      2
    )
    expect(await launches()).toEqual([])
    await key(host, 'Enter')
    await expect.poll(launches).toEqual([{ name: 'Sample 29', clicked: false }])
    await host.mouse.click(bounds.x + pitch * 1.2, y)
    await expect.poll(launches).toEqual([
      { name: 'Sample 29', clicked: false },
      { name: 'Sample 28', clicked: true }
    ])
    await grid.locator('.expand-btn-text').dispatchEvent('click')
    await expect(strip).toHaveCount(0)
    await expect(items).toHaveCount(31)
    await expect(grid.locator('.updated-app')).toHaveCount(0)
    // Exercise opt-in filtering without ever typing into the user's desktop.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('update-recent-rows', {
        recentRows: 3,
        installedRows: 1,
        frequentRows: 2,
        installDays: 90,
        showAppUpdates: true
      })
    )
    await expect(items).toHaveCount(33)
    await expect(items.nth(31)).toContainText('Earlier install')
    await expect(items.last()).toHaveClass(/updated-app/)
    await expect(items.last()).toHaveAttribute('title', /发现更新[\s\S]*4.0 → 4.1/)
    await expect(items.last()).not.toContainText('4.0')
    for (const scheme of ['light', 'dark'] as const) {
      await host.emulateMedia({ colorScheme: scheme })
      await expect(items.last().locator('.app-name')).toHaveCSS(
        'color',
        scheme === 'dark' ? 'rgb(255, 189, 89)' : 'rgb(170, 88, 0)'
      )
    }
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('update-recent-rows', {
        recentRows: 3,
        installedRows: 1,
        frequentRows: 2,
        installDays: 30,
        showAppUpdates: false
      })
    )
    await expect(items).toHaveCount(31)
    await title.dispatchEvent('click')
    await expect(title).toHaveText('最常使用')
    await expect(items).toHaveCount(0)
    // Exercise production history storage, refresh notification, alias migration and exclusions.
    await host.evaluate(async (apps) => {
      await window.ztools.dbPut('command-usage-stats', [
        { type: 'plugin', path: apps[3].path, useCount: 900, lastUsed: 1 }
      ])
      await window.ztools.dbPut('command-history', [
        {
          type: 'direct',
          subType: 'app',
          name: 'Retired',
          path: 'C:/Retired/old.lnk',
          lastUsed: 1,
          useCount: 60
        },
        { type: 'plugin', name: 'Plugin', path: apps[4].path, lastUsed: 2, useCount: 900 },
        {
          type: 'direct',
          subType: 'app',
          name: 'Gone',
          path: 'C:/Gone.exe',
          lastUsed: 3,
          useCount: 1000
        },
        ...apps.slice(1).map((item, i) => ({
          ...item,
          type: 'direct',
          subType: 'app',
          lastUsed: i,
          useCount: i === 30 ? 500 : 50 - i
        }))
      ])
    }, fixtures)
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('history-changed')
    )
    await expect(items).toHaveCount(18)
    await expect(items.first()).toHaveAttribute('title', 'Sample 0')
    await host.mouse.move(x, y)
    await host.mouse.down()
    await host.mouse.move(x - 2.2 * pitch, y, { steps: 8 })
    await host.waitForTimeout(100)
    await host.mouse.up()
    await expect(items.first()).toHaveAttribute('title', 'Sample 2')
    await expect(items.nth(10)).toHaveAttribute('title', 'Sample 11')
    expect(await launches()).toHaveLength(2)
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('update-recent-rows', {
        recentRows: 3,
        installedRows: 1,
        frequentRows: 4
      })
    )
    await expect(items).toHaveCount(31)
    await expect(items.last()).toHaveAttribute('title', 'Sample 30')
    await title.dispatchEvent('click')
    await expect(title).toHaveText('最近使用')
    await host.evaluate(async (apps) => {
      await window.ztools.dbPut(
        'command-history',
        apps.map((item, i) => ({ ...item, type: 'app', lastUsed: 100 - i, useCount: 1 }))
      )
    }, fixtures)
    await host.reload()
    await expect(items).toHaveCount(27)
    await expect(items.first()).toHaveAttribute('title', 'Sample 0')
    await host.mouse.move(x, y)
    await host.mouse.down()
    await host.mouse.move(x - 4 * pitch, y, { steps: 6 })
    await host.mouse.up()
    const lines = strip.locator('.app-grid')
    await expect(lines).toHaveCount(3)
    await expect(lines.nth(0).locator('.app-item')).toHaveCount(9)
    await expect(lines.nth(1).locator('.app-item')).toHaveCount(8)
    await expect(lines.nth(2).locator('.app-item')).toHaveCount(8)
    await expect(lines.nth(2).locator('.app-item').first()).toHaveAttribute('title', 'Sample 20')
    await host.mouse.move(x - 4 * pitch, y)
    await host.mouse.down()
    await host.mouse.move(x, y, { steps: 6 })
    await host.mouse.up()
    await expect(items.first()).toHaveAttribute('title', 'Sample 0')
    expect(await launches()).toHaveLength(2)
    await title.dispatchEvent('click')
    await title.dispatchEvent('click')
    await expect(title).toHaveText('最常使用')
    await expect(items.first()).toHaveAttribute('title', 'Sample 0')
    await expect(items).toHaveCount(18)
    // Secondary commands are omitted only from the installed list, not explicit searches.
    await input(host, '配置工具')
    await expect(host.locator('.app-item[title="配置工具"]')).toHaveCount(1)
    await input(host, 'Sample 10')
    await expect(title).toHaveCount(0)
    await host.locator('.app-item[title="Sample 10"]').first().dispatchEvent('click')
    await expect.poll(launches).toHaveLength(3)
    expect((await launches())[2]).toEqual({ name: 'Sample 10', clicked: true })
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((w) => w.isVisible() || w.isFocused())
      )
    ).toBe(false)
  } finally {
    await app.close()
  }
})

test('quick search calculations and translations work in a hidden isolated source runtime', async () => {
  test.setTimeout(120_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-quick-search-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  await fs.mkdir(legacyRoot)
  const app = await electron.launch({
    args: [projectRoot],
    cwd: projectRoot,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => Boolean(entry[1]))
      ),
      ZTOOLS_E2E: '1',
      ZTOOLS_BACKGROUND_TEST: '1',
      ZTOOLS_DATA_ROOT: dataRoot,
      ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
      ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
    }
  })
  try {
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    // All external effects are replaced BEFORE text entry: no translation traffic, clipboard writes or app launches.
    await app.evaluate(({ ipcMain }) => {
      const state = {
        clipboard: null as null | { type: string; data: string },
        clipboardReads: 0,
        fileQueries: 0,
        copies: [] as string[],
        requests: [] as string[],
        providers: [] as string[],
        settingsOpened: 0,
        launches: 0,
        launchOptions: [] as any[],
        menu: [] as any[],
        addedApps: [] as any[]
      }
      ;(globalThis as any).__quickSearchTest = state
      ipcMain.removeHandler('search:translate-input')
      ipcMain.handle(
        'search:translate-input',
        (_event, text: string, options?: { providerId?: string }) => {
          state.requests.push(text)
          state.providers.push(options?.providerId || '')
          if (
            text === 'retry example' &&
            options?.providerId === 'builtin-youdao' &&
            state.requests.filter((s: string) => s === text).length <= 2
          )
            return { text: '', error: '请求超时' }
          if (text === 'missing keys')
            return { text: '', error: '请配置翻译服务', needsConfiguration: true }
          if (options?.providerId === 'builtin-openai-translation')
            return { text: text.includes('你好') ? 'Hello, world' : '世界你好' }
          return {
            text: text.includes('你好') ? 'Hello world' : '你好，世界',
            phonetic: '/həˈləʊ/',
            meanings: ['问候', '招呼']
          }
        }
      )
      ipcMain.removeHandler('get-last-copied-content')
      ipcMain.handle('get-last-copied-content', () => {
        state.clipboardReads++
        return state.clipboard
      })
      ipcMain.removeHandler('file-search:query')
      ipcMain.handle('file-search:query', () => {
        state.fileQueries++
        return { status: 'ok', total: 0, items: [] }
      })
      ipcMain.removeHandler('copy-to-clipboard')
      ipcMain.handle('copy-to-clipboard', (_event, text: string) => {
        state.copies.push(text)
        return true
      })
      ipcMain.removeAllListeners('open-translation-settings')
      ipcMain.on('open-translation-settings', () => {
        state.settingsOpened++
      })
      ipcMain.removeHandler('launch')
      ipcMain.handle('launch', (_event, options) => {
        state.launches++
        state.launchOptions.push(options)
        return true
      })
      ipcMain.removeHandler('show-context-menu')
      ipcMain.handle('show-context-menu', (_event, items) => {
        state.menu = items
      })
      ipcMain.removeHandler('local-shortcuts:get-all')
      ipcMain.handle('local-shortcuts:get-all', () => [
        { name: 'Nebula', path: 'C:/Start/Nebula.lnk' },
        { name: 'Nebula', path: 'C:/Fixture/Nebula.exe' },
        { name: 'Nebula', alias: '我的工作台', path: 'C:/Start/Nebula.lnk' }
      ])
      ipcMain.removeHandler('get-apps')
      ipcMain.handle('get-apps', () => [
        {
          name: 'Nebula',
          path: 'C:/Start/Nebula.lnk',
          targetPath: 'C:/Fixture/Nebula.exe',
          launchSignature: 'default'
        },
        { name: 'Nebula', path: 'C:/Fixture/Nebula.exe' },
        {
          name: 'Nebula Professional 2027',
          path: 'C:/Desktop/Nebula.lnk',
          targetPath: 'C:/Fixture/Nebula.exe',
          launchSignature: 'default',
          argumentSignature: 'default'
        },
        {
          name: 'BrowserFixture',
          path: 'C:/Start/ProfileA.lnk',
          targetPath: 'C:/Fixture/Browser.exe',
          launchSignature: 'a'.repeat(64),
          argumentSignature: 'a'.repeat(64)
        },
        {
          name: 'BrowserFixture',
          path: 'C:/Start/ProfileB.lnk',
          targetPath: 'C:/Fixture/Browser.exe',
          launchSignature: 'b'.repeat(64),
          argumentSignature: 'b'.repeat(64)
        },
        ...['Drawing', 'Notebook'].map((name, index) => ({
          name: `HostFixture ${name}`,
          path: `C:/Start/${name}.lnk`,
          targetPath: 'C:/Fixture/Host.exe',
          launchSignature: String(index).repeat(64),
          argumentSignature: String(index).repeat(64)
        })),
        ...['v1', 'v2'].map((version) => ({
          name: 'VersionFixture',
          path: `C:/Fixture/${version}/App.exe`
        })),
        ...state.addedApps,
        { name: 'Hello World Editor', path: 'C:/Fixture/hello.exe' },
        { name: '你好助手', path: 'C:/Fixture/nihao.exe' },
        { name: 'Hello World Document', path: 'C:/Fixture/hello.pdf', searchSource: 'files' },
        { name: 'Hello World Settings', path: 'ms-settings:display' }
      ])
    })
    await host.reload()
    await expect(host.locator('.search-input')).toBeAttached()
    await expect(
      host.locator('.placeholder-text, .translation-shortcut-hint, .tab-target-hint')
    ).toHaveCount(0)
    // Source/name duplicates collapse, but aliases still find the same canonical application.
    await input(host, 'Nebula')
    await expect(host.locator('.app-item, .list-item').filter({ hasText: 'Nebula' })).toHaveCount(1)
    for (const alias of ['Professional', '我的工作台']) {
      await input(host, alias)
      await expect(host.locator('.app-item, .list-item')).toHaveCount(1)
      await expect(host.locator('.app-item, .list-item')).toHaveAttribute('title', 'Nebula')
    }
    await input(host, 'BrowserFixture')
    await expect(
      host.locator('.app-item, .list-item').filter({ hasText: 'BrowserFixture' })
    ).toHaveCount(1)
    // A launch variant remains available without opening a real desktop context menu or application.
    await host.locator('.app-item, .list-item').first().dispatchEvent('contextmenu')
    await expect
      .poll(() =>
        app.evaluate(() =>
          (globalThis as any).__quickSearchTest.menu.some(
            (item: any) => item.label === '其他启动方式'
          )
        )
      )
      .toBe(true)
    await app.evaluate(({ BrowserWindow }) => {
      const state = (globalThis as any).__quickSearchTest
      const variants = state.menu.find((item: any) => item.label === '其他启动方式').submenu
      BrowserWindow.getAllWindows()[0].webContents.send('context-menu-command', variants[1].id)
    })
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).__quickSearchTest.launches))
      .toBe(1)
    expect(
      JSON.stringify(await app.evaluate(() => (globalThis as any).__quickSearchTest.launchOptions))
    ).toContain('ProfileB.lnk')
    await app.evaluate(() => {
      ;(globalThis as any).__quickSearchTest.launches = 0
    })
    await input(host, 'HostFixture')
    await expect(host.locator('.app-item, .list-item')).toHaveCount(2)
    // Use Chromium key events so assertions cover the native caret with a populated result grid.
    const editor = host.locator('input.search-input')
    await editor.evaluate((field: HTMLInputElement) => field.setSelectionRange(4, 4))
    /**
     * Read caret positions inside the isolated editor.
     * @returns Selection boundaries or null for unsupported input types.
     */
    const selection = (): Promise<(number | null)[]> =>
      editor.evaluate((field: HTMLInputElement) => [field.selectionStart, field.selectionEnd])
    await editor.press('ArrowLeft')
    expect(await selection()).toEqual([3, 3])
    await editor.press('Shift+ArrowRight')
    expect(await selection()).toEqual([3, 4])
    await editor.press('ArrowRight')
    expect(await selection()).toEqual([4, 4])
    await editor.press('Control+ArrowRight')
    expect(await selection()).toEqual([11, 11])
    await editor.press('Control+Shift+ArrowLeft')
    expect(await selection()).toEqual([0, 11])
    await editor.press('ArrowRight')
    await editor.press('ArrowDown')
    await expect(host.locator('.file-fold.selected')).toHaveCount(1)
    await editor.press('ArrowUp')
    await expect(host.locator('.app-item.selected')).toHaveCount(1)
    await input(host, 'VersionFixture')
    await expect(host.locator('.app-item, .list-item')).toHaveCount(2)
    // Newly installed arbitrary applications receive the same rules on the next index refresh.
    await app.evaluate(({ BrowserWindow }) => {
      const state = (globalThis as any).__quickSearchTest
      state.addedApps = [
        { name: 'FutureFixture', path: 'C:/Future/app.exe' },
        {
          name: 'FutureFixture 9.0',
          path: 'C:/Start/Future.lnk',
          targetPath: 'C:/Future/app.exe',
          launchSignature: 'default',
          argumentSignature: 'default'
        }
      ]
      BrowserWindow.getAllWindows()[0].webContents.send('apps-changed')
    })
    await input(host, 'FutureFixture')
    await expect(host.locator('.app-item, .list-item')).toHaveCount(1)
    await input(host, 'hello')
    await expect(
      host.locator('.app-item, .list-item').filter({ hasText: 'Hello World Editor' }).first()
    ).toBeVisible()
    await expect(
      host.locator('.app-item, .list-item').filter({ hasText: 'Hello World Document' })
    ).toHaveCount(0)
    await expect(
      host.locator('.app-item, .list-item').filter({ hasText: 'Hello World Settings' })
    ).toHaveCount(0)
    await expect(host.locator('.search-translation')).toHaveCount(0)

    await expect(host.locator('.translation-shortcut-hint, .tab-target-hint')).toHaveCount(0)
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).__quickSearchTest.fileQueries))
      .toBeGreaterThan(0)
    await expect(host.locator('.file-fold')).toHaveAttribute('aria-expanded', 'false')
    await expect(host.locator('.file-result')).toHaveCount(0)
    // Ordinary reopening clears old text without reading or prefilling the native clipboard.
    await app.evaluate(({ BrowserWindow }) => {
      const state = (globalThis as any).__quickSearchTest
      state.clipboard = { type: 'text', data: 'old clipboard text' }
      BrowserWindow.getAllWindows()[0].webContents.send('search-session-start')
      BrowserWindow.getAllWindows()[0].webContents.send('focus-search', null)
    })
    await expect(host.locator('.search-input')).toHaveValue('')
    await expect(host.locator('.pasted-text')).toHaveCount(0)
    expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.clipboardReads)).toBe(0)
    // A delayed refocus within the same session must not erase newly typed text.
    await input(host, 'hello')
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('focus-search', null)
    )
    await expect(host.locator('.search-input')).toHaveValue('hello')
    await input(host, '0.1+0.2')
    await expect(host.locator('.quick-calculation')).toContainText('0.3')
    expect(
      await host.locator('.scrollable-content > :first-child').getAttribute('class')
    ).toContain('quick-calculation')
    // This isolated profile has no paper plugin: Enter must not silently copy or launch an app.
    await key(host, 'Enter')
    await expect(host.locator('.quick-calculation')).toContainText('未找到计算稿纸插件')
    expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.copies)).toEqual([])
    expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.launches)).toBe(0)
    await key(host, 'Enter', { ctrlKey: true })
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).__quickSearchTest.copies))
      .toEqual(['0.3'])
    await expect(host.locator('.quick-calculation')).toContainText('已复制')
    await input(host, '1/0')
    await expect(host.locator('.quick-calculation')).toHaveCount(0)

    // Typing never translates by itself, even a natural sentence.
    await input(host, 'hello world')
    await host.waitForTimeout(550)
    await expect(host.locator('.search-translation')).toHaveCount(0)
    expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.requests)).toEqual([])
    // A quick double Space translates with both services; the typed trailing space is removed.
    await input(host, 'hello world ')
    await key(host, ' ')
    await key(host, ' ')
    await expect(host.locator('.search-input')).toHaveValue('hello world')
    const youdao = host.locator('.search-translation[data-provider="builtin-youdao"]')
    const openai = host.locator('.search-translation[data-provider="builtin-openai-translation"]')
    await expect(youdao).toContainText('有道')
    await expect(youdao).toContainText('你好，世界')
    await expect(youdao).toContainText('/həˈləʊ/')
    await expect(youdao).toContainText('问候；招呼')
    await expect(openai).toContainText('OpenAI')
    await expect(openai).toContainText('世界你好')
    expect(
      (await app.evaluate(() => (globalThis as any).__quickSearchTest.providers)).sort()
    ).toEqual(['builtin-openai-translation', 'builtin-youdao'])
    await openai.evaluate((element: HTMLElement) => element.click())
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).__quickSearchTest.copies.at(-1)))
      .toBe('世界你好')
    // Editing the text drops the now-stale translation.
    await input(host, 'hello worl')
    await expect(host.locator('.search-translation')).toHaveCount(0)
    await input(host, 'hello world ')
    await key(host, ' ')
    await key(host, ' ')
    await expect(youdao).toContainText('你好，世界')
    expect(
      await host.evaluate(() => {
        const application = document.querySelector('.app-item, .list-item')!
        const translation = document.querySelector('.search-translation')!
        return Boolean(
          application.compareDocumentPosition(translation) & Node.DOCUMENT_POSITION_FOLLOWING
        )
      })
    ).toBe(true)
    await input(host, '你好世界 ')
    await key(host, ' ')
    await key(host, ' ')
    await expect(youdao).toContainText('Hello world')
    await expect(openai).toContainText('Hello, world')

    // Regression: explicit gestures translate the reported 24-month sentence and >256-char prose.
    const numericSentence = '那我如果买这两个域名邮箱都是24个月，总共的费用是多少'
    const numericBefore = await app.evaluate(
      () => (globalThis as any).__quickSearchTest.requests.length
    )
    await input(host, numericSentence)
    await host.waitForTimeout(550)
    expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.requests.length)).toBe(
      numericBefore
    )
    await input(host, `${numericSentence} `)
    await key(host, ' ')
    await key(host, ' ')
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).__quickSearchTest.requests.slice(-2)))
      .toEqual([numericSentence, numericSentence])
    await expect(youdao).toContainText('你好，世界')
    const longProse = '两个邮箱购买24个月，请计算总价。'.repeat(30)
    await input(host, longProse)
    await key(host, 'T', { ctrlKey: true, shiftKey: true })
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).__quickSearchTest.requests.slice(-2)))
      .toEqual([longProse, longProse])
    await expect(openai).toContainText('世界你好')
    // Explicit intent, not keyword guesses, decides whether the exact source reaches the fake services.
    for (const text of [
      '我刚才买了 Packers 的邮箱，但是它似乎没有出现在我的列表里。我设置密码的时候，它显示我 miss domain ID',
      'How do I reset my password? Error: missing domain ID.',
      '请帮我检查 https://example.com 的邮箱设置',
      '订单编号 DEMO20261114 总价 $24.50',
      '字'.repeat(2001)
    ]) {
      const beforeExplicit = await app.evaluate(
        () => (globalThis as any).__quickSearchTest.requests.length
      )
      await input(host, text)
      await host.waitForTimeout(450)
      expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.requests.length)).toBe(
        beforeExplicit
      )
      await input(host, `${text} `)
      await key(host, ' ')
      await key(host, ' ')
      await expect
        .poll(() => app.evaluate(() => (globalThis as any).__quickSearchTest.requests.slice(-2)))
        .toEqual([text, text])
      await expect(youdao).toContainText('你好，世界')
      await expect(openai).toContainText('世界你好')
    }
    const beforeBlocked = await app.evaluate(
      () => (globalThis as any).__quickSearchTest.requests.length
    )
    await input(host, '字'.repeat(10001))
    await key(host, 'T', { ctrlKey: true, shiftKey: true })
    await expect(youdao).toContainText('10000 字符')
    expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.requests.length)).toBe(
      beforeBlocked
    )

    await input(host, 'retry example')
    await key(host, 'T', { ctrlKey: true, shiftKey: true })
    await expect(youdao).toContainText('回车重试')
    await expect(openai).toContainText('世界你好')
    await expect(youdao.locator('.switch-provider')).toContainText('复制OpenAI译文')
    await youdao.locator('.switch-provider').evaluate((el: HTMLElement) => el.click())
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).__quickSearchTest.copies.at(-1)))
      .toBe('世界你好')
    await youdao.evaluate((el: HTMLElement) => el.click())
    await expect(youdao).toContainText('你好，世界')
    await expect(host.locator('.search-input')).toHaveValue('retry example')
    expect(
      await app.evaluate(
        () =>
          (globalThis as any).__quickSearchTest.requests.filter(
            (s: string) => s === 'retry example'
          ).length
      )
    ).toBe(3)

    await input(host, 'missing keys ')
    await key(host, ' ')
    await key(host, ' ')
    // With no configured service, a single row leads to the settings.
    await expect(host.locator('.search-translation')).toHaveCount(1)
    await expect(host.locator('.search-translation')).toContainText('回车打开翻译设置')
    await host.locator('.search-translation').evaluate((element: HTMLElement) => element.click())
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).__quickSearchTest.settingsOpened))
      .toBe(1)

    // Exercise the same live settings broadcast used after saving the independent feature toggles.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('update-quick-search-settings', {
        autoCalculate: false,
        autoTranslate: false
      })
    })
    await input(host, '4+5')
    await expect(host.locator('.quick-calculation')).toHaveCount(0)
    const before = await app.evaluate(() => (globalThis as any).__quickSearchTest.requests.length)
    await input(host, 'bonjour')
    await host.waitForTimeout(550)
    expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.requests.length)).toBe(
      before
    )
    await key(host, 'T', { ctrlKey: true, shiftKey: true })
    await expect(youdao).toContainText('你好，世界')
    await expect(openai).toContainText('世界你好')
    expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.requests.at(-1))).toBe(
      'bonjour'
    )
    // Plain pasted text stays in the query, and paragraphs stay as a block; neither is sent automatically.
    await input(host, '')
    await app.evaluate(() => {
      ;(globalThis as any).__quickSearchTest.clipboard = { type: 'text', data: 'hello' }
    })
    await host.locator('.search-input').dispatchEvent('paste')
    await expect(host.locator('.search-input')).toHaveValue('hello')
    await expect(host.locator('.pasted-text')).toHaveCount(0)
    const requestsBeforePaste = await app.evaluate(
      () => (globalThis as any).__quickSearchTest.requests.length
    )
    await input(host, '')
    await app.evaluate(() => {
      ;(globalThis as any).__quickSearchTest.clipboard = {
        type: 'text',
        data: '这两个邮箱购买24个月，设置密码失败。\n第二段显示 missing domain ID。'.repeat(20)
      }
    })
    await host.locator('.search-input').dispatchEvent('paste')
    await expect(host.locator('.pasted-text')).toHaveCount(1)
    await host.waitForTimeout(550)
    expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.requests.length)).toBe(
      requestsBeforePaste
    )
    await key(host, 'T', { ctrlKey: true, shiftKey: true })
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).__quickSearchTest.requests.length))
      .toBeGreaterThan(requestsBeforePaste)
    expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.requests.at(-1))).toBe(
      '这两个邮箱购买24个月，设置密码失败。\n第二段显示 missing domain ID。'.repeat(20)
    )
    // Custom settings apply live and disable the old shortcut and both repeated-Space gestures.
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      contents.send('search-session-start')
      contents.send('update-quick-search-settings', {
        autoCalculate: true,
        triggers: {
          translate: { spaceCount: 0, shortcut: 'Ctrl+Shift+Y' },
          files: { spaceCount: 0, shortcut: 'Ctrl+Shift+F' }
        }
      })
    })
    await input(host, 'Please reset my password for the 24 month mailbox')
    const customBefore = await app.evaluate(
      () => (globalThis as any).__quickSearchTest.requests.length
    )
    await key(host, 'T', { ctrlKey: true, shiftKey: true })
    await input(host, 'Please reset my password for the 24 month mailbox ')
    await key(host, ' ')
    await key(host, ' ')
    await key(host, ' ')
    await host.waitForTimeout(450)
    expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.requests.length)).toBe(
      customBefore
    )
    await expect(host.locator('.file-search-page')).toHaveCount(0)
    await key(host, 'Y', { ctrlKey: true, shiftKey: true })
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).__quickSearchTest.requests.length))
      .toBeGreaterThan(customBefore)
    await input(host, 'file query')
    const beforeFiles = await app.evaluate(
      () => (globalThis as any).__quickSearchTest.requests.length
    )
    await key(host, 'F', { ctrlKey: true, shiftKey: true })
    await expect(host.locator('.file-search-page')).toBeAttached()
    await expect(host.locator('.search-input')).toHaveValue('file query')
    await key(host, 'Y', { ctrlKey: true, shiftKey: true })
    expect(await app.evaluate(() => (globalThis as any).__quickSearchTest.requests.length)).toBe(
      beforeFiles
    )
    expect(
      await app.evaluate(({ BrowserWindow, app }) => ({
        visible: BrowserWindow.getAllWindows().some((window) => window.isVisible()),
        focused: BrowserWindow.getFocusedWindow() !== null,
        root: app.getPath('userData'),
        launches: (globalThis as any).__quickSearchTest.launches
      }))
    ).toEqual({ visible: false, focused: false, root: dataRoot, launches: 0 })
  } finally {
    await app.close()
  }
})
