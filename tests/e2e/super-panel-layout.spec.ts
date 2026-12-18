import {
  expect,
  test,
  _electron as electron,
  type ElectronApplication,
  type Locator
} from '@playwright/test'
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
    // Exercise actual PNG decoding with a retired package path and a manual sibling.
    const manual =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const imagePath = path.join(dataRoot, 'new.png')
    await fs.writeFile(imagePath, Buffer.from(manual.split(',')[1], 'base64'))
    const fresh = 'ztools-icon://' + encodeURIComponent(imagePath)
    await host.evaluate(
      async ({ fresh, manual }) => {
        await (window as any).ztools.dbPut(
          'cached-commands',
          ['fixture/1', 'fixture/2'].map((path) => ({ name: path, path, icon: fresh }))
        )
        await (window as any).ztools.dbPut('super-panel-pinned', [
          {
            isFolder: true,
            name: 'Group',
            items: [
              {
                type: 'direct',
                path: 'fixture/1',
                name: 'One',
                icon: 'ztools-icon://obsolete.png'
              },
              { type: 'direct', path: 'fixture/2', name: 'Two', panelIcon: manual }
            ]
          }
        ])
      },
      { fresh, manual }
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
    const preview = page.locator('.folder-icon img')
    await expect(preview.first()).toHaveAttribute('src', fresh)
    await expect(preview.first()).toHaveJSProperty('naturalWidth', 1)
    await expect(preview.nth(1)).toHaveAttribute('src', manual)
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
    const members = page.locator('.folder-popup-grid img')
    await expect(members.first()).toHaveAttribute('src', fresh)
    await expect(members.nth(1)).toHaveAttribute('src', manual)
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
    if (process.platform === 'win32') {
      await page.evaluate(() => (window as any).ztools.superPanelShowPinned())
      await add.click()
      await dialog.getByLabel('类型').selectOption('hotkey')
      await expect(dialog.getByLabel('执行方式')).toHaveValue('auto')
      await dialog.getByLabel('执行方式').selectOption('global')
      await expect(dialog.getByText('点击图标发送 Win+Ctrl+O')).toBeAttached()
      await dialog.getByRole('button', { name: '保存' }).click()
      const keyboard = root.locator('.grid-item').filter({ hasText: '屏幕键盘' })
      await expect(keyboard.locator('img')).toHaveJSProperty('naturalWidth', 48)
      const saved = await host.evaluate(() => (window as any).ztools.dbGet('super-panel-pinned'))
      expect(saved.find((item: any) => item.type === 'panel-hotkey')?.hotkeyMode).toBe('global')
      await keyboard.click()
      await expect(page.getByRole('alert')).toHaveText('当前无法发送快捷键')
    }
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

/**
 * Read the center pixel Chromium actually drew, not just the img source attribute.
 * @param image Shortcut image in the editor, grid or folder.
 * @returns RGBA channels after decoding the current image.
 */
async function renderedIconColor(image: Locator): Promise<number[]> {
  return image.evaluate(async (node: HTMLImageElement) => {
    await node.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(
      node,
      Math.floor(node.naturalWidth / 2),
      Math.floor(node.naturalHeight / 2),
      1,
      1,
      0,
      0,
      1,
      1
    )
    return Array.from(ctx.getImageData(0, 0, 1, 1).data)
  })
}

/**
 * Wrap a PNG or a 32-bit Windows bitmap in a single-frame ICO directory.
 * @param frame Actual image payload.
 * @param size Square image side in pixels.
 * @returns ICO file bytes.
 */
function iconFile(frame: Buffer, size: number): Buffer {
  const header = Buffer.alloc(22)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(1, 4)
  header[6] = header[7] = size
  header.writeUInt16LE(1, 10)
  header.writeUInt16LE(32, 12)
  header.writeUInt32LE(frame.length, 14)
  header.writeUInt32LE(header.length, 18)
  return Buffer.concat([header, frame])
}

test('edits panel presentation and adds files, directories and installed apps', async () => {
  test.setTimeout(150_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-editor-'))
  const folder = path.join(dataRoot, '资料 测试'),
    file = path.join(folder, '试用.txt'),
    art = path.join(dataRoot, '自选图标.ico')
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
    const testColors = await app.evaluate(({ nativeImage }) => {
      const image = nativeImage.createFromBitmap(Buffer.from([33, 66, 210, 255]), {
        width: 1,
        height: 1
      })
      return {
        png: image.toPNG().toString('base64'),
        jpeg: image.toJPEG(98).toString('base64'),
        transparent: nativeImage
          .createFromBitmap(Buffer.alloc(4), { width: 1, height: 1 })
          .toPNG()
          .toString('base64')
      }
    })
    const png = Buffer.from(testColors.png, 'base64')
    await fs.writeFile(art, iconFile(png, 1))
    const transparent = path.join(dataRoot, '透明.png'),
      jpg = path.join(dataRoot, '照片.jpg'),
      colorPng = path.join(dataRoot, '原图.png')
    await fs.writeFile(transparent, Buffer.from(testColors.transparent, 'base64'))
    await fs.writeFile(jpg, Buffer.from(testColors.jpeg, 'base64'))
    await fs.writeFile(colorPng, png)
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
        const iconFiles = [
          fixtures.art,
          fixtures.art,
          fixtures.transparent,
          fixtures.jpg,
          fixtures.colorPng
        ]
        dialog.showOpenDialog = (async (owner: any, opts: any) => {
          if (
            owner !==
            BrowserWindow.getAllWindows().find((w) =>
              w.webContents.getURL().includes('super-panel.html')
            )
          )
            throw new Error('Expected a panel-owned picker')
          const chosen = opts.filters?.[0]?.extensions.includes('png')
            ? iconFiles.shift()!
            : opts.properties.includes('openDirectory')
              ? fixtures.folder
              : fixtures.file
          return { canceled: false, filePaths: [chosen] }
        }) as typeof dialog.showOpenDialog
      },
      { art, folder, file, transparent, jpg, colorPng }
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
    const preview = editor.locator('.icon-row img')
    await expect(preview).toHaveAttribute('src', /^data:image\/png/)
    await expect.poll(() => renderedIconColor(preview)).toEqual([210, 66, 33, 255])
    // Replace the file at the same path with a classic ICO containing a distinct green DIB.
    const dib = Buffer.alloc(48)
    dib.writeUInt32LE(40)
    dib.writeInt32LE(1, 4)
    dib.writeInt32LE(2, 8)
    dib.writeUInt16LE(1, 12)
    dib.writeUInt16LE(32, 14)
    dib.set([35, 172, 64, 255], 40)
    await fs.writeFile(art, iconFile(dib, 1))
    await editor.getByRole('button', { name: '选择图标' }).click()
    await expect.poll(() => renderedIconColor(preview)).toEqual([64, 172, 35, 255])
    await editor.getByRole('button', { name: '选择图标' }).click()
    await expect(editor.getByRole('alert')).toContainText('完全透明')
    await expect.poll(() => renderedIconColor(preview)).toEqual([64, 172, 35, 255])
    await expect(editor.locator('.icon-row img')).toHaveAttribute('src', /^data:image\/png/)
    await save.click()
    await fs.unlink(art)
    await page.evaluate(() => (window as any).ztools.superPanelShowPinned())
    const tile = root.locator('.grid-item').filter({ hasText: '常用文档' })
    await expect(tile.locator('img')).toHaveAttribute('src', /^data:image\/png/)
    await expect.poll(() => renderedIconColor(tile.locator('img'))).toEqual([64, 172, 35, 255])
    await tile.click()
    await root.locator('[data-folder]').click()
    const group = page.locator('.folder-popup-grid')
    await group.locator('.grid-item').filter({ hasText: '原指令' }).click({ button: 'right' })
    await editor.getByLabel('名称').fill('常用计算')
    await editor.getByRole('button', { name: '选择图标' }).click()
    // JPEG may round the source color by a few levels. Check the actual tint and opacity.
    await expect
      .poll(async () => {
        const [r, g, b, a] = await renderedIconColor(preview)
        return Math.abs(r - 210) < 5 && Math.abs(g - 66) < 5 && Math.abs(b - 33) < 5 && a === 255
      })
      .toBe(true)
    await editor.getByRole('button', { name: '选择图标' }).click()
    await expect.poll(() => renderedIconColor(preview)).toEqual([210, 66, 33, 255])
    await save.click()
    await expect(group.getByText('常用计算')).toBeVisible()
    await expect
      .poll(() =>
        renderedIconColor(
          group.locator('.grid-item').filter({ hasText: '常用计算' }).locator('img')
        )
      )
      .toEqual([210, 66, 33, 255])
    await expect
      .poll(() => renderedIconColor(root.locator('.folder-thumb').first()))
      .toEqual([210, 66, 33, 255])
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
test('wheel saves independent directions and launches once on release without taking focus', async () => {
  test.setTimeout(90000)
  if (process.platform !== 'win32') return
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-wheel-'))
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
        { name: 'Docs', type: 'panel-website', path: 'https://example.org/' },
        { type: 'panel-hotkey', path: 'Win+V', name: 'Clipboard', hotkeyMode: 'global' }
      ])
    )
    await app.evaluate(({ shell }) => {
      const seen: string[] = []
      ;(globalThis as any).wheelSeen = seen
      shell.openExternal = async (url) => {
        seen.push(url)
      }
    })
    await preparePanel(app)
    await expect.poll(() => app.windows().length).toBe(2)
    const panel = app.windows().find((w) => w !== host)!
    await expect(panel.locator('.super-panel')).toBeAttached()
    await panel.evaluate(() => (window as any).ztools.superPanelShowPinned())
    await panel.getByRole('button', { name: '快捷轮盘' }).click()
    const dialog = panel.getByRole('dialog', { name: '快捷轮盘' })
    await expect(dialog.getByText('Docs（当前）')).toBeAttached()
    await dialog.getByLabel('↑ 上', { exact: true }).selectOption('-1')
    await dialog.getByLabel('→ 右', { exact: true }).selectOption('0')
    await dialog.getByText('保存', { exact: true }).click()
    await expect(dialog).not.toBeAttached()
    const saved = await host.evaluate(() => (window as any).ztools.dbGet('super-panel-wheel-v1'))
    expect(saved).toHaveLength(8)
    expect(saved[0]).toBeNull()
    expect(saved[1].hotkeyMode).toBe('global')
    expect(saved[2].name).toBe('Docs')
    await host.evaluate(() => (window as any).ztools.dbPut('super-panel-pinned', []))
    /**
     * Drive the actual isolated controller with fake positions and no input hook.
     * @param kind Test edge.
     * @param x Logical coordinate.
     * @param y Logical coordinate.
     * @returns Completion of the IPC event.
     */
    async function gesture(kind: string, x = 300, y = 300) {
      await app.evaluate(
        ({ ipcMain }, edge) => {
          ipcMain.emit('super-panel:test-wheel', {}, edge)
        },
        { kind, x, y, owner: 33 }
      )
    }
    await gesture('prepare')
    await expect.poll(() => app.windows().length).toBe(3)
    const wheel = app.windows().find((w) => w !== host && w !== panel)!
    await expect(wheel.locator('.dial')).toBeAttached()
    await wheel.waitForLoadState('load')
    await gesture('begin')
    await gesture('move', 780)
    await expect(wheel.locator('.hub strong')).toHaveText('Docs')
    await expect(wheel.locator('.spoke.chosen')).toHaveCount(1)
    await gesture('end')
    await gesture('begin')
    await gesture('cancel')
    await gesture('end', 500)
    await gesture('begin')
    await gesture('end', 300, 100)
    expect(await app.evaluate(() => (globalThis as any).wheelSeen)).toEqual([])
    await gesture('begin')
    await gesture('end', 500)
    await gesture('end', 500)
    expect(await app.evaluate(() => (globalThis as any).wheelSeen)).toEqual([
      'https://example.org/'
    ])
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((w) => w.isVisible())
      )
    ).toBe(false)
  } finally {
    await app.close()
    await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
  }
})
