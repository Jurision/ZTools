import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')

test('panel creates, groups and launches websites without a shortcut file', async () => {
  test.setTimeout(90_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-web-shortcut-'))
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
      ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot
    }
  })
  try {
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    await host.evaluate(() =>
      (window as any).ztools.dbPut('super-panel-pinned', [
        {
          isFolder: true,
          name: 'Group',
          items: [
            { type: 'direct', path: 'fixture/1', name: 'One' },
            { type: 'direct', path: 'fixture/2', name: 'Two' }
          ]
        }
      ])
    )
    // Capture the final shell handoff without launching a browser or contacting the site.
    await app.evaluate(({ shell }) => {
      const opened: string[] = []
      ;(globalThis as any).openedWebsites = opened
      shell.openExternal = async (url: string) => {
        opened.push(url)
      }
    })
    await preparePanel(app)
    await expect.poll(() => app.windows().length).toBe(2)
    const page = app.windows().find((w) => w !== host)!
    await expect(page.locator('.super-panel')).toBeAttached()
    await page.evaluate(() => (window as any).ztools.superPanelShowPinned())
    const add = page.getByRole('button', { name: '添加快捷方式', exact: true })
    await add.click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('网址').fill('file:///C:/example')
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(dialog.getByRole('alert')).toHaveText('请输入有效的网页地址')
    await dialog.getByLabel('网址').fill('example.org/path?q=1#top')
    await dialog.getByLabel('名称').fill('My Site')
    await dialog.getByLabel('名称').press('Enter')
    const root = page.locator('.pinned-grid')
    await expect(root.locator('.grid-name')).toHaveText(['Group', 'My Site'])
    await root.locator('[data-folder]').click()
    await page.locator('.folder-popup-header').getByRole('button', { name: '添加快捷方式' }).click()
    await dialog.getByLabel('网址').fill('https://EXAMPLE.org/path?q=1#top')
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(dialog.getByRole('alert')).toHaveText('这个网页已在超级面板中')
    await dialog.getByLabel('网址').fill('example.net')
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(page.locator('.folder-popup-grid .grid-name')).toHaveText([
      'One',
      'Two',
      'example.net'
    ])
    await expect
      .poll(() =>
        host.evaluate(
          async () => (await (window as any).ztools.dbGet('super-panel-pinned'))[0].items[2].path
        )
      )
      .toBe('https://example.net/')
    await page.evaluate(() => (window as any).ztools.superPanelShowPinned())
    await page.locator('.pinned-grid .grid-item').filter({ hasText: 'My Site' }).click()
    expect(await app.evaluate(() => (globalThis as any).openedWebsites)).toEqual([
      'https://example.org/path?q=1#top'
    ])
    // A selected address is offered in the search view; Esc discards it.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().includes('super-panel.html'))!
        .webContents.send('super-panel-data', {
          type: 'search',
          results: [],
          clipboardContent: { type: 'text', text: 'https://example.edu/test' }
        })
    )
    await add.click()
    await expect(dialog.getByLabel('网址')).toHaveValue('https://example.edu/test')
    await dialog.getByLabel('网址').press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(
      await page.evaluate(
        async () =>
          (
            await (window as any).ztools.superPanelLaunch({
              type: 'panel-website',
              path: 'javascript:alert(1)'
            })
          ).success
      )
    ).toBe(false)
    expect(await app.evaluate(() => (globalThis as any).openedWebsites)).toHaveLength(1)
  } finally {
    await app.close()
    await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
  }
})

test('pinned grid distinguishes icon grouping from gap sorting and cancellation', async () => {
  test.setTimeout(90_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-panel-drag-'))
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
      ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot
    }
  })
  try {
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    await preparePanel(app)
    await expect.poll(() => app.windows().length).toBe(2)
    const page = app.windows().find((p) => p !== host)!
    await expect(page.locator('.super-panel')).toBeAttached()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().includes('super-panel.html'))!
        .webContents.setBackgroundThrottling(false)
    })
    const fixtures = ['Chat', 'Mail', 'Quotes', 'Music', 'Calendar'].map((name, i) => ({
      name,
      path: 'C:\\fixture\\' + name + (i === 2 ? '' : '.exe'),
      type: i === 2 ? 'folder' : 'app'
    }))
    await page.evaluate(async (items) => {
      await (window as any).ztools.updateSuperPanelPinnedOrder(items)
      await (window as any).ztools.superPanelShowPinned()
    }, fixtures)
    const grid = page.locator('.pinned-grid')
    const names = grid.locator('.grid-name')
    const tile = (name: string) =>
      grid.locator('.grid-item').filter({ has: page.getByText(name, { exact: true }) })
    /**
     * Drive Chromium mouse input inside the hidden panel, using its actual tile geometry.
     * @param from Source tile title.
     * @param to Destination tile title.
     * @param edge Use the tile's left border for insertion.
     * @returns Destination tile for checking its preview.
     */
    async function drag(from: string, to: string, edge = false) {
      const src = (await tile(from).locator(':scope > :first-child').boundingBox())!
      const dst = (await tile(to).locator(':scope > :first-child').boundingBox())!
      const bounds = (await tile(to).boundingBox())!
      await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2)
      await page.mouse.down()
      await page.mouse.move(edge ? bounds.x - 0.5 : dst.x + dst.width / 2, dst.y + dst.height / 2, {
        steps: 6
      })
      return tile(to)
    }
    await expect(names).toHaveText(fixtures.map((i) => i.name))
    await expect(await drag('Chat', 'Mail')).toHaveAttribute('data-drop', 'merge')
    await page.mouse.up()
    await expect(names).toHaveText(['新文件夹', 'Quotes', 'Music', 'Calendar'])
    await expect(await drag('Quotes', '新文件夹')).toHaveAttribute('data-drop', 'merge')
    await page.mouse.up()
    await expect(names).toHaveText(['新文件夹', 'Music', 'Calendar'])
    await expect(await drag('Calendar', 'Music', true)).toHaveAttribute('data-drop', 'before')
    await page.mouse.up()
    await expect(names).toHaveText(['新文件夹', 'Calendar', 'Music'])
    const cancelTarget = await drag('Calendar', 'Music')
    await expect(cancelTarget).toHaveAttribute('data-drop', 'merge')
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(names).toHaveText(['新文件夹', 'Calendar', 'Music'])
    // Crossing a ready merge then releasing outside must also leave both entries alone.
    await expect(await drag('Music', 'Calendar')).toHaveAttribute('data-drop', 'merge')
    await page.mouse.move(2, 2)
    await page.mouse.up()
    await page.evaluate(() => (window as any).ztools.superPanelShowPinned())
    await expect(names).toHaveText(['新文件夹', 'Calendar', 'Music'])
    await tile('新文件夹').click()
    await expect(page.locator('.folder-popup-grid .grid-name')).toHaveText([
      'Mail',
      'Chat',
      'Quotes'
    ])
    const stored = await host.evaluate(() => (window as any).ztools.dbGet('super-panel-pinned'))
    expect(stored[0].items).toEqual([fixtures[1], fixtures[0], fixtures[2]])
    expect(stored.slice(1)).toEqual([fixtures[4], fixtures[3]])
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((w) => w.isVisible())
      )
    ).toBe(false)
  } finally {
    await app.close()
    await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('folder transfers keep disabled members and group identities through reload', async () => {
  test.setTimeout(120_000)
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-folder-transfer-'))
  const legacy = path.join(root, 'legacy')
  await fs.mkdir(legacy)
  const application = await electron.launch({
    args: [projectRoot],
    cwd: projectRoot,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((e): e is [string, string] => !!e[1])
      ),
      ZTOOLS_E2E: '1',
      ZTOOLS_BACKGROUND_TEST: '1',
      ZTOOLS_DATA_ROOT: root,
      ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
      ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
    }
  })
  try {
    const host = await application.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    await preparePanel(application)
    await expect.poll(() => application.windows().length).toBe(2)
    const panel = application.windows().find((w) => w !== host)!
    await expect(panel.locator('.super-panel')).toBeAttached()
    const shortcut = (name: string) => ({ name, type: 'app', path: 'fixture/' + name })
    const muted = { ...shortcut('Muted'), type: 'plugin' }
    const hiddenRoot = { ...muted, name: 'Hidden top', featureCode: 'top' }
    const alpha = {
      id: 'fixture-A',
      isFolder: true,
      name: 'Alpha',
      items: [shortcut('One'), muted, shortcut('Two')]
    }
    const beta = {
      id: 'fixture-B',
      isFolder: true,
      name: 'Beta',
      items: [shortcut('Three'), shortcut('Four')]
    }
    await host.evaluate(async (plugin) => {
      const api = (window as any).ztools
      const installed = (await api.dbGet('plugins')) ?? []
      await api.dbPut('plugins', [...installed, { name: plugin.name, path: plugin.path }])
      await api.openTranslationSettings()
    }, muted)
    /**
     * Toggle the fixture plugin via the same settings API used on the desktop.
     * @param disabled Requested plugin state.
     * @returns Promise resolved once the settings handler acknowledges the change.
     */
    async function disable(disabled: boolean) {
      await expect
        .poll(
          () =>
            application.evaluate(
              async ({ webContents }, input) => {
                const settings = webContents
                  .getAllWebContents()
                  .find((w) => w.getURL().startsWith('http://127.0.0.1:15177'))
                if (!settings) return null
                return settings.executeJavaScript(
                  'window.ztools.internal.setPluginDisabled(' +
                    JSON.stringify(input.path) +
                    ',' +
                    input.disabled +
                    ')'
                )
              },
              { path: muted.path, disabled }
            ),
          { timeout: 30000 }
        )
        .toMatchObject({ success: true })
    }
    await disable(true)
    await panel.evaluate(
      async ({ alpha, beta, hiddenRoot }) => {
        const api = (window as any).ztools
        await api.updateSuperPanelPinnedOrder([alpha, hiddenRoot, beta])
        api.superPanelShowPinned()
      },
      { alpha, beta, hiddenRoot }
    )
    const grid = panel.locator('.pinned-grid')
    const popup = panel.locator('.folder-popup-grid')
    const tile = (scope: typeof grid, name: string) =>
      scope.locator('.grid-item').filter({ has: panel.getByText(name, { exact: true }) })
    /**
     * Press a member and hold outside the sheet until the root grid receives the drag.
     * @param name Visible shortcut in the open folder.
     * @returns Promise resolved while the mouse is still down.
     */
    async function leave(name: string) {
      await tile(popup, name).click({ trial: true })
      const src = (await tile(popup, name).locator(':scope > :first-child').boundingBox())!
      const sheet = (await panel.locator('.folder-popup-panel').boundingBox())!
      await panel.mouse.move(src.x + src.width / 2, src.y + src.height / 2)
      await panel.mouse.down()
      await panel.mouse.move(src.x + src.width / 2, sheet.y / 2, { steps: 8 })
      await expect(popup).toHaveCount(0)
    }
    await expect(grid.locator('.grid-name')).toHaveText(['Alpha', 'Beta'])
    await tile(grid, 'Alpha').click()
    await expect(popup.locator('.grid-name')).toHaveText(['One', 'Two'])
    await tile(popup, 'Two').click({ trial: true })
    const one = (await tile(popup, 'One').boundingBox())!
    const two = (await tile(popup, 'Two').boundingBox())!
    await panel.mouse.move(two.x + two.width / 2, two.y + 20)
    await panel.mouse.down()
    await panel.mouse.move(one.x + 4, one.y + 20, { steps: 7 })
    await expect(tile(popup, 'One')).toHaveAttribute('data-drop', 'before')
    await panel.mouse.up()
    await expect(popup.locator('.grid-name')).toHaveText(['Two', 'One'])
    await leave('Two')
    const dest = tile(grid, 'Beta')
    const icon = (await dest.locator(':scope > :first-child').boundingBox())!
    await panel.mouse.move(icon.x + icon.width / 2, icon.y + icon.height / 2)
    await expect(dest).toHaveAttribute('data-drop', 'merge')
    await panel.mouse.up()
    await dest.click()
    await expect(popup.locator('.grid-name')).toHaveText(['Three', 'Four', 'Two'])
    await leave('Two')
    await panel.keyboard.press('Escape')
    await panel.mouse.up()
    await dest.click()
    await expect(popup.locator('.grid-name')).toHaveText(['Three', 'Four', 'Two'])
    await leave('Two')
    const bounds = (await grid.boundingBox())!
    await panel.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height - 15)
    await expect(dest).toHaveAttribute('data-drop', 'after')
    await panel.mouse.up()
    await expect(grid.locator('.grid-name')).toHaveText(['Alpha', 'Beta', 'Two'])
    // Removing a second member leaves one real shortcut and releases it immediately.
    await dest.click()
    await leave('Four')
    const tail = tile(grid, 'Two')
    await panel.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height - 15)
    await expect(tail).toHaveAttribute('data-drop', 'after')
    await panel.mouse.up()
    await expect(grid.locator('.grid-name')).toHaveText(['Alpha', 'Three', 'Two', 'Four'])
    // Reload through IPC and re-enable the same plugin in the isolated database.
    await disable(false)
    await panel.evaluate(() => (window as any).ztools.superPanelShowPinned())
    await expect(grid.locator('.grid-name')).toHaveText([
      'Alpha',
      'Hidden top',
      'Three',
      'Two',
      'Four'
    ])
    await tile(grid, 'Alpha').click()
    await expect(popup.locator('.grid-name')).toHaveText(['Muted', 'One'])
    const saved = await host.evaluate(() => (window as any).ztools.dbGet('super-panel-pinned'))
    expect(saved).toEqual([
      { ...alpha, items: [muted, shortcut('One')] },
      hiddenRoot,
      shortcut('Three'),
      shortcut('Two'),
      shortcut('Four')
    ])
    expect(
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((w) => w.isVisible())
      )
    ).toBe(false)
  } finally {
    await application.close()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
})

/**
 * Create or reposition the actual panel through the background-only main-process test entry.
 * @param application Isolated source Electron instance.
 * @param edge Whether to summon at the work area's lower right corner.
 * @returns Work area and requested summon point for assertions.
 */
async function preparePanel(application: ElectronApplication, edge = false) {
  return application.evaluate(({ ipcMain, screen }, atEdge) => {
    const workArea = screen.getPrimaryDisplay().workArea
    const point = atEdge
      ? { x: workArea.x + workArea.width - 1, y: workArea.y + workArea.height - 1 }
      : { x: workArea.x + 10, y: workArea.y + 10 }
    ipcMain.emit('super-panel:test-prepare', null, point)
    return { workArea, point }
  }, edge)
}

test('panel saves only size, follows each summon point and stays hidden in background tests', async ({}, testInfo) => {
  test.setTimeout(90_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-panel-layout-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  await fs.mkdir(legacyRoot)
  const launchOptions = {
    args: [projectRoot],
    cwd: projectRoot,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => Boolean(entry[1]))
      ),
      ZTOOLS_E2E: '1',
      ZTOOLS_BACKGROUND_TEST: '1',
      ZTOOLS_DATA_ROOT: dataRoot,
      ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot
    }
  }
  let application: ElectronApplication | undefined
  try {
    application = await electron.launch(launchOptions)
    let host = await application.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    await preparePanel(application)
    await expect.poll(async () => (await application!.windows()).length).toBe(2)
    const panel = (await application.windows()).find((page) => page !== host)!
    await expect(panel.locator('.super-panel')).toBeAttached()
    // Normal summon sends pinned/search data after preparing the window. Exercise
    // the real pinned-data IPC without triggering clipboard capture or mouse hooks.
    await panel.evaluate(() => (window as any).ztools.superPanelShowPinned())
    await expect(panel.locator('.search-header')).toBeAttached()
    expect(
      await panel
        .locator('.header-text')
        .evaluate((node) => getComputedStyle(node).getPropertyValue('-webkit-app-region'))
    ).toBe('drag')
    expect(
      await panel
        .locator('.header-actions')
        .evaluate((node) => getComputedStyle(node).getPropertyValue('-webkit-app-region'))
    ).toBe('no-drag')

    // Load a legacy singleton and enough tiles to measure wrapping in both grids.
    await host.evaluate(async () => {
      const api = (window as any).ztools
      const items = Array.from({ length: 21 }, (_, i) => ({
        name: 'Entry ' + i,
        path: 'fixture/' + i,
        type: 'app'
      }))
      await api.dbPut('super-panel-pinned', [
        { id: 'single', name: 'Legacy', isFolder: true, items: [items[0]] },
        { id: 'many', name: 'Many', isFolder: true, items },
        ...items.slice(1)
      ])
    })
    await panel.evaluate(() => (window as any).ztools.superPanelShowPinned())
    const rootGrid = panel.locator('.pinned-grid')
    const folderGrid = panel.locator('.folder-popup-grid')
    await expect(rootGrid.locator('.grid-name').first()).toHaveText('Entry 0')
    expect(
      await host.evaluate(
        async () => (await (window as any).ztools.dbGet('super-panel-pinned'))[0].name
      )
    ).toBe('Entry 0')
    /**
     * Measure rendered tracks and the first shortcut at the current native window size.
     * @param grid Root or folder grid locator.
     * @returns Column count, tile and icon sizes in logical pixels.
     */
    async function metrics(grid: typeof rootGrid) {
      return grid.evaluate((el) => {
        const tile = el.querySelector('.grid-item') as HTMLElement
        const icon = tile.firstElementChild as HTMLElement
        return [
          getComputedStyle(el).gridTemplateColumns.split(/\s+/).length,
          tile.offsetWidth,
          tile.offsetHeight,
          icon.offsetWidth,
          icon.offsetHeight
        ]
      })
    }
    const narrow = await metrics(rootGrid)
    expect(narrow).toEqual([3, 70, 88, 36, 36])
    await rootGrid.locator('[data-folder]').click()
    await expect.poll(() => metrics(folderGrid)).toEqual(narrow)
    await application.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes('super-panel.html')
      )!
      win.setContentSize(540, 420)
    })
    await expect.poll(() => metrics(rootGrid)).toEqual([7, ...narrow.slice(1)])
    await expect.poll(() => metrics(folderGrid)).toEqual([7, ...narrow.slice(1)])
    await panel.locator('.super-panel').press('ArrowDown')
    await expect(folderGrid.locator('.selected .grid-name')).toHaveText('Entry 7')
    await panel.locator('.super-panel').press('Escape')
    await expect(folderGrid).toHaveCount(0)
    await panel.evaluate(() => (window as any).ztools.superPanelShowPinned())
    await expect(rootGrid.locator('.selected .grid-name')).toHaveText('Entry 0')
    await panel.locator('.super-panel').press('ArrowDown')
    await expect(rootGrid.locator('.selected .grid-name')).toHaveText('Entry 6')
    // Intercept the native menu in the hidden test host and choose a real partner entry.
    await application.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('show-context-menu')
      ipcMain.handle('show-context-menu', (event, menu) => {
        const create = menu
          .find((item: { id: string }) => item.id === 'add-folder-group')
          ?.submenu.find((item: { label: string }) => item.label === '新建文件夹')
        const partner = create?.submenu.find((item: { label: string }) => item.label === 'Entry 2')
        if (!partner) throw new Error('Second member missing from the new-folder menu')
        event.sender.send('context-menu-command', partner.id)
      })
    })
    await rootGrid.locator('.grid-item').first().click({ button: 'right' })
    await expect(folderGrid.locator('.grid-name')).toHaveText(['Entry 0', 'Entry 2'])
    await expect(panel.locator('.folder-rename-input')).toBeAttached()

    // Emulate the native event rather than relying on setBounds, which intentionally does not save.
    await application.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((item) =>
        item.webContents.getURL().includes('super-panel.html')
      )!
      const bounds = { ...win.getBounds(), width: 360, height: 480 }
      win.emit('will-resize', { preventDefault() {} }, bounds, { edge: 'bottom-right' })
      win.setBounds(bounds)
      win.emit('blur')
    })
    await expect
      .poll(() => host.evaluate(() => (window as any).ztools.dbGet('super-panel-window-size')))
      .toEqual({ width: 360, height: 480 })
    const { workArea } = await preparePanel(application, true)
    const state = await application.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((item) =>
        item.webContents.getURL().includes('super-panel.html')
      )!
      return {
        bounds: win.getBounds(),
        resizable: win.isResizable(),
        visible: BrowserWindow.getAllWindows().some((item) => item.isVisible()),
        focused: BrowserWindow.getFocusedWindow() !== null
      }
    })
    expect(state).toEqual({
      bounds: {
        x: workArea.x + workArea.width - Math.min(360, workArea.width),
        y: workArea.y + workArea.height - Math.min(480, workArea.height),
        width: Math.min(360, workArea.width),
        height: Math.min(480, workArea.height)
      },
      resizable: true,
      visible: false,
      focused: false
    })
    if (process.env.ZTOOLS_ALLOW_TEST_SCREENSHOTS === '1')
      await panel.screenshot({ path: testInfo.outputPath('super-panel-resized.png') })
    await application.close()
    application = await electron.launch(launchOptions)
    host = await application.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    expect(
      await host.evaluate(() => (window as any).ztools.dbGet('super-panel-window-size'))
    ).toEqual({ width: 360, height: 480 })
    const { point } = await preparePanel(application)
    await expect
      .poll(async () =>
        application!.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows().find((item) =>
            item.webContents.getURL().includes('super-panel.html')
          )
          return win
            ? { x: win.getBounds().x, y: win.getBounds().y, visible: win.isVisible() }
            : null
        })
      )
      .toEqual({ x: point.x, y: point.y, visible: false })
  } finally {
    await application?.close()
  }
})

test('edits panel presentation and adds files, directories and installed apps', async () => {
  test.setTimeout(150_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-editor-'))
  const folder = path.join(dataRoot, '资料 测试'),
    file = path.join(folder, '试用.txt'),
    art = path.join(dataRoot, '图标.png')
  await fs.mkdir(folder)
  await fs.writeFile(file, 'fixture')
  const legacy = path.join(dataRoot, 'legacy')
  await fs.mkdir(legacy)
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
      ZTOOLS_LEGACY_USER_DATA_PATH: legacy
    }
  })
  try {
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    const png = await app.evaluate(({ nativeImage }) =>
      nativeImage
        .createFromBitmap(Buffer.alloc(16, 255), { width: 2, height: 2 })
        .toPNG()
        .toString('base64')
    )
    await fs.writeFile(art, Buffer.from(png, 'base64'))
    await host.evaluate(async () =>
      (window as any).ztools.dbPut('super-panel-pinned', [
        {
          id: 'examples',
          isFolder: true,
          name: 'Group',
          items: [
            { name: '原指令', type: 'plugin', path: 'fixture/plugin', featureCode: 'calc' },
            { name: 'Keep', type: 'direct', path: 'fixture/keep' }
          ]
        }
      ])
    )
    await preparePanel(app)
    await expect.poll(() => app.windows().length).toBe(2)
    const page = app.windows().find((p) => p !== host)!
    await expect(page.locator('.super-panel')).toBeAttached()
    await app.evaluate(
      ({ ipcMain, dialog, shell, BrowserWindow }, fixtures) => {
        ipcMain.removeHandler('get-apps')
        ipcMain.handle('get-apps', () => [
          { name: 'Archive Desk', path: 'uwp:Fixture!Archive', aliases: ['文档台'] }
        ])
        ipcMain.removeHandler('show-context-menu')
        ipcMain.handle('show-context-menu', (ev, items) => {
          const action = items.find((i: { id: string }) => i.id === 'edit-panel-shortcut')
          ev.sender.send('context-menu-command', action.id)
        })
        const opens: string[] = []
        ;(globalThis as any).panelOpenedPaths = opens
        shell.openPath = async (target) => {
          opens.push(target)
          return ''
        }
        dialog.showOpenDialog = (async (owner: any, opts: any) => {
          if (
            owner !==
            BrowserWindow.getAllWindows().find((w) =>
              w.webContents.getURL().includes('super-panel.html')
            )
          )
            throw new Error('Expected a panel-owned picker')
          const chosen = opts.filters?.[0]?.extensions.includes('png')
            ? fixtures.art
            : opts.properties.includes('openDirectory')
              ? fixtures.folder
              : fixtures.file
          return { canceled: false, filePaths: [chosen] }
        }) as typeof dialog.showOpenDialog
      },
      { art, folder, file }
    )
    await page.evaluate(() => (window as any).ztools.superPanelShowPinned())
    const root = page.locator('.pinned-grid'),
      editor = page.getByRole('dialog')
    const add = page.locator('.pinned-header').getByRole('button', { name: '添加快捷方式' })
    const save = editor.getByRole('button', { name: '保存' })
    await add.click()
    await editor.getByLabel('类型').selectOption('file')
    await editor.getByRole('button', { name: '浏览…' }).click()
    await expect(editor.getByLabel('路径')).toHaveValue(file)
    await save.click()
    await expect(root.getByText('试用.txt')).toBeVisible()
    await root.locator('.grid-item').filter({ hasText: '试用.txt' }).click({ button: 'right' })
    await editor.getByLabel('名称').fill('常用文档')
    await editor.getByRole('button', { name: '选择图标' }).click()
    await expect(editor.locator('.icon-row img')).toHaveAttribute('src', /^data:image\/png/)
    await save.click()
    await fs.unlink(art)
    await page.evaluate(() => (window as any).ztools.superPanelShowPinned())
    const tile = root.locator('.grid-item').filter({ hasText: '常用文档' })
    await expect(tile.locator('img')).toHaveAttribute('src', /^data:image\/png/)
    await tile.click()
    await root.locator('[data-folder]').click()
    const group = page.locator('.folder-popup-grid')
    await group.locator('.grid-item').filter({ hasText: '原指令' }).click({ button: 'right' })
    await editor.getByLabel('名称').fill('常用计算')
    await save.click()
    await expect(group.getByText('常用计算')).toBeVisible()
    await page.locator('.folder-popup-header').getByRole('button', { name: '添加快捷方式' }).click()
    await editor.getByLabel('类型').selectOption('folder')
    await editor.getByRole('button', { name: '浏览…' }).click()
    await expect(editor.getByLabel('路径')).toHaveValue(folder)
    await save.click()
    await group.locator('.grid-item').filter({ hasText: '资料 测试' }).click()
    await add.click()
    await editor.getByLabel('类型').selectOption('app')
    await editor.getByLabel('查找应用').fill('文档台')
    await editor.getByRole('button', { name: 'Archive Desk' }).click()
    await save.click()
    await expect(root.getByText('Archive Desk')).toBeVisible()
    expect(await app.evaluate(() => (globalThis as any).panelOpenedPaths)).toEqual([file, folder])
    const entries = await host.evaluate(() => (window as any).ztools.dbGet('super-panel-pinned'))
    expect(entries[0].items[0]).toMatchObject({
      name: '原指令',
      panelName: '常用计算',
      featureCode: 'calc'
    })
    expect(entries[2]).toMatchObject({ type: 'direct', path: 'uwp:Fixture!Archive' })
    await tile.click({ button: 'right' })
    await editor.getByRole('button', { name: '恢复默认' }).click()
    await save.click()
    await expect(tile.locator('img')).toHaveAttribute('src', /^ztools-icon:/)
  } finally {
    await app.close()
    await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
  }
})
