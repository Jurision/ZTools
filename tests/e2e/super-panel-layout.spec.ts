import {
  expect,
  test,
  _electron as electron,
  type ElectronApplication,
  type Locator
} from './managed-test'
import fs from 'node:fs/promises'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import path from 'node:path'

/**
 * Exercise real pointer input in the hidden Electron page, including a change
 * from another primary key so the single-key default cannot mask a failed click.
 * @param form Active shortcut editor.
 * @returns Completion once Tab is selected with the editor still open.
 */
async function chooseTabWithMouse(form: Locator): Promise<void> {
  const trigger = form.getByRole('button', { name: '主键', exact: true })
  const list = form.getByRole('listbox', { name: '主键列表' })
  await trigger.click()
  await list.getByRole('option', { name: 'F1', exact: true }).click()
  await expect(trigger).toContainText('F1')
  await trigger.click()
  await list.hover()
  const before = await list.evaluate((el) => el.scrollTop)
  await form.page().mouse.wheel(0, 140)
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(before)
  const tab = list.getByRole('option', { name: 'Tab', exact: true })
  await tab.scrollIntoViewIfNeeded()
  await expect(tab).toBeInViewport({ ratio: 0.95 })
  await tab.click()
  await expect(list).not.toBeAttached()
  await expect(trigger).toContainText('Tab')
  await expect(form).toBeVisible()
}
const projectRoot = path.resolve(__dirname, '../..')

test('panel creates, groups and launches websites without a shortcut file', async () => {
  // Includes creating and removing an AI action with a hidden Electron renderer.
  test.setTimeout(150_000)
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
    await app.evaluate(({ ipcMain }) =>
      ipcMain.emit('super-panel:test-prepare', null, { x: 80, y: 80, fixtureApp: 'Demo.exe' })
    )
    await page.evaluate(() => (window as any).ztools.superPanelShowPinned())
    const toggle = page.locator('.layout-toggle')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    const tile = page.locator('.pinned-grid .grid-item').filter({ hasText: 'My Site' })
    const src = await tile.boundingBox()
    const dest = await page.locator('button[aria-label="新增面板页"]').boundingBox()
    await page.mouse.move(src!.x + 16, src!.y + 16)
    await page.mouse.down()
    await page.mouse.move(dest!.x + 9, dest!.y + 9, { steps: 12 })
    await page.mouse.up()
    await expect(page.locator('[data-panel-page="1"]')).toHaveAttribute('aria-current', 'true')
    await expect(tile).toHaveCount(1)
    await page.locator('[data-panel-page="0"]').click()
    await expect(tile).toHaveCount(0)
    await toggle.click()
    await expect(tile).toHaveCount(1)
    await toggle.click()
    await expect(tile).toHaveCount(0)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    // An isolated panel must show the fallback but never transmit a keystroke.
    if (process.platform === 'win32') {
      const capture = page.getByRole('button', { name: '复制取词' })
      await expect(capture).toBeVisible()
      await capture.click()
      await expect(page.locator('.website-launch-error')).toContainText('原窗口')
    }
    await app.evaluate(({ ipcMain }) => {
      ipcMain.emit('super-panel:test-prepare', null, {
        x: 100,
        y: 100,
        fixtureText: 'https://example.edu/test'
      })
    })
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
    await expect(page.locator('.selection-ai button')).toHaveCount(4)
    await expect(page.locator('.selection-preview')).toHaveText('https://example.edu/test')
    await add.click()
    await expect(dialog.getByLabel('网址')).toHaveValue('https://example.edu/test')
    await dialog.getByLabel('网址').press('Escape')
    await expect(dialog).toHaveCount(0)
    const editor = page.getByRole('button', { name: '编辑选区操作' })
    const done = page.getByRole('button', { name: '完成编辑' })
    await editor.click()
    await page.getByRole('button', { name: '＋ 添加操作' }).click()
    await dialog.getByLabel('网址').fill('https://selection.example.org/')
    await dialog.getByLabel('名称').fill('OnlyText')
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(page.locator('.selection-editor')).toContainText('OnlyText')
    await page.getByRole('button', { name: '移除', exact: true }).click()
    await expect(page.locator('.selection-editor')).not.toContainText('OnlyText')
    await page.getByPlaceholder('指令名').fill('提取日期')
    await page.getByPlaceholder('提示词，自动附上选中文字').fill('只列日期')
    await page.getByText('保存指令', { exact: true }).click()
    await done.click()
    await expect(page.locator('.selection-ai')).toContainText('提取日期')
    await editor.click()
    await page.getByPlaceholder('指令名').fill('提取日期')
    await page.locator('.custom-ai').getByText('删除', { exact: true }).click()
    await page.getByRole('checkbox', { name: /拟回复/ }).uncheck()
    await done.click()
    await expect(page.locator('.selection-ai button')).toHaveCount(3)
    // Only use synthetic commands. No plugin code or real files enter this test.
    let firstFile = true
    for (const kind of ['text', 'image', 'file', 'folder', 'file', 'folder']) {
      await app.evaluate(({ BrowserWindow }, kind) => {
        BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().includes('super-panel.html'))!
          .webContents.send('super-panel-data', {
            type: 'search',
            results: [
              {
                name: '共享文件',
                pluginName: 'fileshare',
                featureCode: 'share',
                path: 'fake-plugin'
              },
              { name: '测试', pluginName: 'fixture', featureCode: 'test', path: 'other' }
            ],
            clipboardContent:
              kind === 'text'
                ? { type: 'text', text: 'fixture' }
                : kind === 'image'
                  ? { type: 'image', image: 'fixture' }
                  : {
                      type: 'file',
                      files: [{ path: 'example', name: 'example', isDirectory: kind === 'folder' }]
                    }
          })
      }, kind)
      await expect(page.locator('.search-list .list-name').last()).toHaveText('测试')
      if (kind === 'text') await expect(page.locator('.selection-ai button')).toHaveCount(3)
      if (kind === 'folder') {
        await expect(page.getByText('选中的文件夹 1 个')).toBeVisible()
        await expect(page.getByText('文件共享', { exact: true })).toBeVisible()
      } else if (kind === 'file') {
        await expect(page.getByText('选中的文件 1 个')).toBeVisible()
        await editor.click()
        const item = page.getByRole('checkbox', { name: /文件共享/ })
        if (firstFile) {
          await item.uncheck()
          firstFile = false
        } else await expect(item).not.toBeChecked()
        await done.click()
        await expect(page.getByText('文件共享', { exact: true })).toHaveCount(0)
      } else await expect(page.getByText('文件共享', { exact: true })).toHaveCount(0)
    }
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
      await page.evaluate(() => (window as any).ztools.superPanelShowPinned())
      await add.click()
      await dialog.getByLabel('类型').selectOption('hotkey')
      await dialog.getByRole('button', { name: '单键', exact: true }).click()
      await chooseTabWithMouse(dialog)
      await expect(dialog.getByLabel('执行方式')).toBeDisabled()
      await dialog.getByText('＋ 添加下一步').click()
      await expect(dialog.getByLabel('第1步后延迟')).toHaveValue('150')
      await dialog.getByLabel('删除第2步').click()
      await dialog.getByRole('button', { name: '保存' }).click()
      await expect(root.locator('.grid-item').filter({ hasText: 'Tab' })).toBeAttached()
      const pins = await host.evaluate(() => (window as any).ztools.dbGet('super-panel-pinned'))
      expect(pins).toContainEqual(
        expect.objectContaining({ type: 'panel-hotkey', path: 'Tab', hotkeyMode: 'window' })
      )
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

test('hidden panel restores manual movement and resize across summons and restarts', async ({}, testInfo) => {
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

    await panel.locator('.folder-rename-input').press('Enter')
    await panel.locator('.super-panel').press('Escape')
    await expect(folderGrid).toHaveCount(0)
    await application.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('show-context-menu')
      ipcMain.handle('show-context-menu', (event, menu) => {
        const action = menu.find((item: { id: string }) => item.id?.startsWith('delete-folder:'))
        if (!action) throw Error('Missing group removal')
        event.sender.send('context-menu-command', action.id)
      })
    })
    await rootGrid.locator('.grid-item').first().click({ button: 'right' })
    await panel.locator('.panel-undo button').click()
    await rootGrid.locator('.grid-item').first().click()
    await expect(folderGrid.locator('.grid-name')).toHaveText(['Entry 0', 'Entry 2'])
    // Upgrade a size-only profile and verify a second summon cannot move it.
    await host.evaluate(() =>
      (window as any).ztools.dbPut('super-panel-window-size', { width: 519, height: 440 })
    )
    const first = await preparePanel(application)
    await preparePanel(application, true)
    expect(
      await host.evaluate(() => (window as any).ztools.dbGet('super-panel-window-size'))
    ).toMatchObject({ ...first.point, width: 519, height: 440 })

    // Use native gesture events with an actual hidden BrowserWindow. Programmatic
    // bounds changes alone must not update the stored user placement.
    const placement = await application.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows().find((item) =>
        item.webContents.getURL().includes('super-panel.html')
      )!
      const { workArea } = screen.getPrimaryDisplay()
      const size = { width: Math.min(360, workArea.width), height: Math.min(480, workArea.height) }
      const resized = { ...win.getBounds(), ...size }
      win.emit('will-resize', { preventDefault() {} }, resized, { edge: 'bottom-right' })
      win.setBounds(resized)
      win.emit('resized')
      const moved = {
        ...size,
        x: workArea.x + Math.min(80, workArea.width - size.width),
        y: workArea.y + Math.min(65, workArea.height - size.height)
      }
      win.emit('will-move', { preventDefault() {} }, moved)
      win.setBounds(moved)
      win.emit('moved')
      win.emit('blur')
      return moved
    })
    await expect
      .poll(() => host.evaluate(() => (window as any).ztools.dbGet('super-panel-window-size')))
      .toMatchObject(placement)
    await preparePanel(application, true)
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
      bounds: placement,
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
    ).toMatchObject(placement)
    await preparePanel(application)
    await expect
      .poll(async () =>
        application!.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows().find((item) =>
            item.webContents.getURL().includes('super-panel.html')
          )
          return win ? { ...win.getBounds(), visible: win.isVisible() } : null
        })
      )
      .toEqual({ ...placement, visible: false })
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
/**
 * Launch an isolated hidden instance for a single wheel scenario.
 * @returns The managed Electron instance and its temporary profile path.
 */
async function launchWheelFixture() {
  // Never share the installed profile or the legacy database.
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
  return { app, dataRoot }
}

test('wheel edits a single Tab into a delayed sequence and persists it', async () => {
  test.setTimeout(150000)
  if (process.platform !== 'win32') return
  const { app, dataRoot } = await launchWheelFixture()
  try {
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    await host.evaluate(() =>
      (window as any).ztools.dbPut('super-panel-pinned', [
        { name: 'Docs', type: 'panel-website', path: 'https://example.org/' },
        { type: 'panel-hotkey', path: 'Win+V', name: 'Clipboard', hotkeyMode: 'global' }
      ])
    )
    await preparePanel(app)
    await expect.poll(() => app.windows().length).toBe(2)
    const panel = app.windows().find((w) => w !== host)!
    await expect(panel.locator('.super-panel')).toBeAttached()
    await panel.evaluate(() => (window as any).ztools.superPanelShowPinned())
    const dialog = panel.locator('.wheel-editor')
    /**
     * Locate a direction in the live editor.
     * @param i Clockwise position from the top.
     * @returns Interactive slot.
     */
    const slot = (i: number) => dialog.locator('[data-wheel-slot="' + i + '"]')
    const btn = panel.getByRole('button', { name: '快捷轮盘', exact: true })
    // Test editing independently of the drag, appearance and gesture sequence.
    await btn.click()
    const form = dialog.locator('dialog[open]')
    await slot(4).click()
    await dialog.getByText('＋ 添加应用或快捷方式').click()
    await form.getByLabel('类型').selectOption('hotkey')
    await form.getByRole('button', { name: '单键', exact: true }).click()
    await chooseTabWithMouse(form)
    await expect(form.getByText('点击图标发送 Tab')).toBeAttached()
    await form.getByText('保存', { exact: true }).click()
    await expect(slot(4)).toHaveAttribute('title', 'Tab')
    await slot(4).click({ button: 'right' })
    await dialog.getByRole('menuitem', { name: '编辑名称和图标' }).click()
    await expect(form.getByRole('button', { name: '主键' })).toContainText('Tab')
    await chooseTabWithMouse(form)
    await form.getByText('＋ 添加下一步').click()
    await form.getByLabel('第1步后延迟').fill('175')
    await form.getByText('保存', { exact: true }).click()
    await expect(slot(4)).toHaveAttribute('title', 'Tab → Enter')
    await dialog.locator('header .save').click()
    await expect(dialog).not.toBeAttached()
    const saved = await host.evaluate(() => (window as any).ztools.dbGet('super-panel-wheel-v1'))
    expect(saved[4]).toMatchObject({
      type: 'panel-hotkey',
      path: 'seq:Tab@175;Enter',
      hotkeyMode: 'window'
    })
  } finally {
    // Release windows before removing their temporary profile.
    await app.close()
    await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
  }
})

test('wheel saves independent directions and launches once on release without taking focus', async () => {
  test.setTimeout(process.env.ZTOOLS_LOW_IMPACT === '1' ? 240000 : 150000)
  if (process.platform !== 'win32') return
  const { app, dataRoot } = await launchWheelFixture()
  try {
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    await host.evaluate(() =>
      (window as any).ztools.dbPut('super-panel-pinned', [
        { name: 'Docs', type: 'panel-website', path: 'https://example.org/' },
        { type: 'panel-hotkey', path: 'Win+V', name: 'Clipboard', hotkeyMode: 'global' }
      ])
    )
    await app.evaluate(({ shell, ipcMain }) => {
      ipcMain.removeHandler('get-apps')
      ipcMain.handle('get-apps', () => [
        { name: 'WheelFixture', path: 'C:/fake/WheelFixture.exe', type: 'direct' }
      ])
      ipcMain.removeHandler('super-panel:pick-asset')
      ipcMain.handle('super-panel:pick-asset', () => ({
        value:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      }))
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
    const dialog = panel.locator('.wheel-editor')
    /**
     * Locate a direction in the live editor.
     * @param i Clockwise position from the top.
     * @returns Interactive slot.
     */
    const slot = (i: number) => dialog.locator('[data-wheel-slot="' + i + '"]')
    const btn = panel.getByRole('button', { name: '快捷轮盘', exact: true })
    // Start from the actual panel grid, open the preview by hovering the wheel icon.
    const source = await panel
      .locator('.pinned-grid .grid-item')
      .filter({ hasText: 'Docs' })
      .boundingBox()
    const header = await btn.boundingBox()
    if (!source || !header) throw Error('missing wheel drag source')
    await panel.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
    await panel.mouse.down()
    await panel.mouse.move(header.x + header.width / 2, header.y + header.height / 2, { steps: 8 })
    await expect(slot(0)).toHaveAttribute('title', 'Docs')
    const target = await slot(4).boundingBox()
    if (!target) throw Error('no preview slot')
    await panel.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 4 })
    await panel.mouse.up()
    await expect(slot(4)).toHaveAttribute('title', 'Docs')
    await dialog.getByText('加页', { exact: true }).click()
    await expect(slot(4)).toHaveAttribute('title', '添加快捷方式')
    await dialog.getByRole('button', { name: '上一页' }).click()
    await expect(slot(4)).toHaveAttribute('title', 'Docs')
    await dialog.getByRole('button', { name: '下一页' }).click()
    await dialog.getByText('删页', { exact: true }).click()
    await expect(slot(4)).toHaveAttribute('title', 'Docs')
    // Opaque editor even when Windows injects transparent acrylic or mica underneath.
    await expect(panel.locator('.pinned-header')).toBeHidden()
    await expect(panel.locator('.pinned-grid')).toBeHidden()
    for (const scheme of ['dark', 'light'] as const) {
      await panel.emulateMedia({ colorScheme: scheme })
      await panel.evaluate(
        (material) => {
          document.documentElement.classList.add('os-windows')
          document.documentElement.setAttribute('data-material', material)
          document.documentElement.style.setProperty('--bg-color', 'transparent')
        },
        scheme === 'dark' ? 'mica' : 'acrylic'
      )
      const surface = scheme === 'dark' ? 'rgb(40, 43, 49)' : 'rgb(247, 248, 250)'
      await expect(dialog).toHaveCSS('background-color', surface)
      await expect(dialog.locator('nav')).toHaveCSS('background-color', surface)
      expect(
        await dialog.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          // DOMRect is fractional at Windows display scaling, while innerWidth is integral.
          return [rect.left, rect.top, rect.width - innerWidth, rect.height - innerHeight].map(
            (value) => Math.round(Math.abs(value))
          )
        })
      ).toEqual([0, 0, 0, 0])
    }
    await slot(4).click({ button: 'right' })
    await expect(dialog.getByRole('menu')).toHaveCSS('background-color', 'rgb(247, 248, 250)')
    await dialog.getByRole('menuitem', { name: '移出轮盘' }).click()
    await expect(slot(4)).toHaveAttribute('title', '添加快捷方式')
    await slot(0).dragTo(slot(2))
    await expect(slot(2)).toHaveAttribute('title', 'Docs')
    await expect(slot(0)).toHaveAttribute('title', '添加快捷方式')
    await slot(2).click({ button: 'right' })
    await dialog.getByRole('menuitem', { name: '编辑名称和图标' }).click()
    const form = dialog.locator('dialog[open]')
    await form.getByRole('button', { name: '选择图标' }).click()
    await expect(form.locator('.icon-row img')).toHaveJSProperty('naturalWidth', 1)
    await form.getByLabel('名称').fill('Wheel Docs')
    await form.getByText('保存', { exact: true }).click()
    await expect(slot(2)).toHaveAttribute('title', 'Wheel Docs')
    await slot(6).click()
    await dialog.getByText('＋ 添加应用或快捷方式').click()
    await form.getByPlaceholder('应用名称').fill('WheelFixture')
    await form.locator('.choices button').filter({ hasText: 'WheelFixture' }).first().click()
    await form.getByText('保存', { exact: true }).click()
    await expect(slot(6)).toHaveAttribute('title', 'WheelFixture')
    await dialog.getByText('手感与大小').click()
    await dialog.getByLabel('浅色外观').check()
    await dialog.getByLabel('显示名称').uncheck()
    await dialog.getByLabel('选中颜色').evaluate((el) => {
      ;(el as HTMLInputElement).value = '#239465'
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await expect(dialog.locator('.dial')).toHaveClass(/light/)
    await expect(dialog.locator('.hub strong')).toHaveText(/^(左|右|上|下)/)
    await dialog.getByLabel('显示名称').check()
    for (const [label, n] of [
      ['长按时间', 410],
      ['轮盘直径', 360],
      ['中心半径', 52],
      ['图标大小', 48],
      ['不透明度', 82]
    ] as const) {
      await dialog.getByRole('slider', { name: label }).evaluate((el, value) => {
        ;(el as HTMLInputElement).value = String(value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }, n)
    }
    await dialog.locator('header .save').click()
    await expect(dialog).not.toBeAttached()
    expect(
      await host.evaluate(() => (window as any).ztools.dbGet('super-panel-wheel-settings'))
    ).toEqual({
      holdMs: 410,
      diameter: 360,
      deadZone: 52,
      iconSize: 48,
      opacity: 82,
      light: true,
      showName: true,
      accent: '#239465'
    })
    expect(
      await host.evaluate(() => (window as any).ztools.dbGet('super-panel-pinned'))
    ).toHaveLength(2)
    await expect(panel.locator('.pinned-header')).toBeVisible()
    await expect(panel.locator('.pinned-grid')).toBeVisible()
    // Stale automatic images must resolve like the wheel itself. Never rewrite the saved pins.
    await host.evaluate(async () => {
      const api = (window as any).ztools
      const icon =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      await api.dbPut('cached-commands', [
        { name: 'Refreshed', type: 'direct', path: 'C:/fake/fresh.exe', icon }
      ])
      await api.dbPut('super-panel-pinned', [
        {
          name: 'Refreshed',
          type: 'direct',
          path: 'C:/fake/fresh.exe',
          icon: 'data:image/png;base64,broken'
        },
        {
          name: 'Missing',
          type: 'direct',
          path: 'C:/fake/missing.exe',
          icon: 'data:image/png;base64,broken'
        },
        { name: 'Custom', type: 'direct', path: 'C:/fake/custom.exe', panelIcon: icon }
      ])
    })
    await btn.click()
    const choices = dialog.locator('aside .choices button')
    for (const name of ['Refreshed', 'Custom'])
      await expect(choices.filter({ hasText: name }).locator('img')).toHaveJSProperty(
        'naturalWidth',
        1
      )
    await expect(choices.filter({ hasText: 'Missing' }).locator('.fallback')).toHaveCount(1)
    expect(
      await host.evaluate(
        async () => (await (window as any).ztools.dbGet('super-panel-pinned'))[0].icon
      )
    ).toContain('broken')
    await expect(slot(2)).toHaveAttribute('title', 'Wheel Docs')
    await expect(dialog.locator('header')).toHaveCSS('-webkit-app-region', 'drag')
    await expect(dialog.locator('header .save')).toHaveCSS('-webkit-app-region', 'no-drag')
    await expect(dialog.locator('.workspace')).toHaveCSS('-webkit-app-region', 'no-drag')
    // Start on the actual image and drop near the outside edge of an occupied sector.
    const dial = await dialog.locator('.dial.preview').boundingBox()
    const image = await slot(2).locator('img').boundingBox()
    if (!dial || !image) throw new Error('wheel unavailable')
    await panel.mouse.move(image.x + image.width / 2, image.y + image.height / 2)
    await panel.mouse.down()
    await panel.mouse.move(dial.x + dial.width * 0.91, dial.y + dial.height * 0.28, { steps: 3 })
    await expect(dialog.locator('.wheel-ghost img')).toHaveCount(1)
    await expect(slot(1)).toHaveClass(/chosen/)
    await panel.mouse.up()
    await expect(dialog.locator('.wheel-ghost')).toHaveCount(0)
    await expect(slot(1)).toHaveAttribute('title', 'Wheel Docs')
    await expect(slot(2)).toHaveAttribute('title', 'Clipboard')
    await slot(1).dragTo(dialog.locator('.hub'))
    await expect(slot(1)).toHaveAttribute('title', 'Wheel Docs')
    await slot(2).click()
    await dialog.getByText('移出', { exact: true }).click()
    await dialog.locator('header').getByText('取消').click()
    await expect(dialog).not.toBeAttached()
    const saved = await host.evaluate(() => (window as any).ztools.dbGet('super-panel-wheel-v1'))
    expect(saved).toHaveLength(8)
    expect(saved[0]).toBeNull()
    expect(saved[1].hotkeyMode).toBe('global')
    expect(saved[2].name).toBe('Docs')
    expect(saved[2].panelIcon).toMatch(/^data:image\/png;base64,/)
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
    await host.evaluate(async (saved) => {
      const api = (window as any).ztools
      const group = { id: 'demo', name: 'Group', isFolder: true, path: 'wheel-group:demo' }
      await api.dbPut('super-panel-pinned', [
        {
          ...group,
          items: Array.from({ length: 9 }, (_, i) => ({
            ...saved[2],
            name: 'Child' + i,
            panelName: 'Child' + i
          }))
        }
      ])
      await api.dbPut('super-panel-wheel-v1', [
        ...saved,
        ...saved.map((s: any, i: number) => (i === 2 ? group : s))
      ])
    }, saved)
    // The native overlay can be shown while Chromium is still paused on its first frame.
    // Text and geometry alone do not detect a fully transparent wheel.
    const expectPaintedWheel = async (): Promise<void> => {
      await expect(wheel.locator('.dial')).toHaveCSS('opacity', '0.82')
      const frames = await wheel
        .locator('.dial')
        .evaluate((dial) =>
          dial.getAnimations().flatMap((a) => (a.effect as KeyframeEffect).getKeyframes())
        )
      expect(frames.some((frame) => Number(frame.opacity) === 0)).toBe(false)
    }
    await gesture('begin')
    await expectPaintedWheel()
    await gesture('next')
    await gesture('move', 414)
    await expect(wheel.locator('.hub strong')).toHaveText('Group')
    await gesture('end', 414)
    await expect(wheel.locator('.hub strong')).toHaveText('Group')
    await gesture('move', 300, 190)
    await expect(wheel.locator('.hub strong')).toHaveText('Child0')
    await expectPaintedWheel()
    await gesture('next', 300, 190)
    await wheel.waitForTimeout(400)
    expect(await app.evaluate(() => (globalThis as any).wheelSeen)).toEqual([])
    await gesture('move')
    await gesture('move', 300, 190)
    await expect(wheel.locator('.hub strong')).toHaveText('Child8')
    await gesture('cancel')
    await host.evaluate(async (saved) => {
      const api = (window as any).ztools
      await api.dbPut('super-panel-pinned', [])
      await api.dbPut('super-panel-wheel-v1', saved)
    }, saved)
    if (process.platform === 'win32' && process.env.ZTOOLS_TEST_RUNNER) {
      const { physical, logical, width } = await app.evaluate(({ screen }) => {
        const d = screen.getPrimaryDisplay()
        const logical = {
          x: Math.round(d.workArea.x + d.workArea.width / 2),
          y: Math.round(d.workArea.y + d.workArea.height / 2)
        }
        return {
          physical: screen.dipToScreenPoint(logical),
          logical,
          width: Math.round(d.bounds.width * d.scaleFactor)
        }
      })
      const [pixels, begin, end, cancel] = execFileSync(
        process.env.ZTOOLS_TEST_RUNNER,
        ['--fixture', String(physical.x), String(physical.y)],
        { windowsHide: true, timeout: 8000, encoding: 'utf8' }
      )
        .trim()
        .split(/\r?\n/)
      expect(Math.abs(Number(pixels) - width)).toBeLessThanOrEqual(2)
      expect([begin, end, cancel].map((s) => s.split(' ')[0])).toEqual(['begin', 'end', 'cancel'])
      const box = await app.evaluate(
        ({ ipcMain, BrowserWindow }, lines) => {
          for (const line of lines) ipcMain.emit('super-panel:test-wire', {}, line)
          return BrowserWindow.getAllWindows()
            .find((w) => w.webContents.getURL().includes('wheel=1'))!
            .getContentBounds()
        },
        [begin, end]
      )
      await expect(wheel.locator('.hub small')).toHaveText('移出关闭')
      await expectPaintedWheel()
      expect(Math.abs(box.x + box.width / 2 - logical.x)).toBeLessThanOrEqual(2)
      expect(Math.abs(box.y + box.height / 2 - logical.y)).toBeLessThanOrEqual(2)
      await app.evaluate(({ ipcMain }, line) => {
        ipcMain.emit('super-panel:test-wire', {}, line.replace(/\d{13}$/, String(Date.now())))
      }, cancel)
    }
    await gesture('begin')
    await gesture('move', 414)
    await expect(wheel.locator('.hub strong')).toHaveText('Wheel Docs')
    await expect(wheel.locator('[data-wheel-slot="2"] img')).toHaveJSProperty('naturalWidth', 1)
    await expect(wheel.locator('.spoke.chosen')).toHaveCount(1)
    await gesture('end')
    await gesture('begin')
    await gesture('cancel')
    await gesture('end', 500)
    await gesture('begin')
    await gesture('end', 300, 100)
    expect(await app.evaluate(() => (globalThis as any).wheelSeen)).toEqual([])
    await gesture('begin')
    await gesture('move', 414)
    await gesture('end', 414, 290)
    await gesture('end', 414)
    expect(await app.evaluate(() => (globalThis as any).wheelSeen)).toEqual([
      'https://example.org/'
    ])
    const launched = () => app.evaluate(() => (globalThis as any).wheelSeen.length)
    await gesture('begin')
    await gesture('end')
    await expect(wheel.locator('.hub small')).toHaveText('移出关闭')
    await gesture('move', 414)
    await expect(wheel.locator('.dwell')).toHaveCount(1)
    await gesture('move')
    await expect(wheel.locator('.dwell')).toHaveCount(0)
    await gesture('move', 414)
    await gesture('move', 600)
    await gesture('move', 414)
    await wheel.waitForTimeout(420)
    expect(await launched()).toBe(1)
    await gesture('begin')
    await gesture('end')
    await gesture('move', 414)
    await expect.poll(launched).toBe(2)
    // Dispatch a direct click with no prior move. Do not move the desktop cursor.
    await gesture('begin')
    await gesture('end')
    await expect(wheel.locator('.hub small')).toHaveText('移出关闭')
    await wheel.locator('.dial').evaluate((el) => {
      for (let i = 0; i < 2; i++)
        el.dispatchEvent(
          new PointerEvent('pointerdown', {
            button: 0,
            clientX: innerWidth / 2 + 114,
            clientY: innerHeight / 2,
            bubbles: true
          })
        )
    })
    await expect.poll(launched).toBe(3)
    await gesture('begin')
    await gesture('move', 414)
    await gesture('end', 600)
    await gesture('end', 414)
    expect(await launched()).toBe(3)
    // Persist a private profile. Fake foreground process "test" must not change the global layout.
    await btn.click()
    await dialog.getByLabel('按应用切换轮盘').selectOption('+')
    await dialog.getByLabel('程序文件名').fill('test.exe')
    await dialog.getByRole('button', { name: '载入' }).click()
    await expect(dialog.getByLabel('按应用切换轮盘')).toHaveValue('test.exe')
    await slot(2).click()
    await dialog.getByText('移出', { exact: true }).click()
    await dialog.locator('header .save').click()
    await expect(dialog).not.toBeAttached()
    expect(
      await host.evaluate(
        async () =>
          (await (window as any).ztools.dbGet('super-panel-wheel-profiles-v1'))['test.exe'][2]
      )
    ).toBeNull()
    await gesture('begin')
    await gesture('move', 414)
    await expect(wheel.locator('.hub strong')).not.toHaveText('Wheel Docs')
    await gesture('cancel')
    await btn.click()
    await dialog.getByLabel('按应用切换轮盘').selectOption('test.exe')
    await dialog.getByRole('button', { name: '恢复默认', exact: true }).click()
    await dialog.getByRole('button', { name: '确认移除', exact: true }).click()
    await expect(dialog.getByLabel('按应用切换轮盘')).toHaveValue('')
    await dialog.locator('header .save').click()
    await expect(dialog).not.toBeAttached()
    await btn.click()
    await slot(2).click()
    await dialog.getByText('建组', { exact: true }).click()
    await dialog.getByLabel('组名').fill('Links')
    await dialog.locator('header .save').click()
    await expect(dialog).not.toBeAttached()
    await btn.click()
    await slot(2).click()
    await dialog.getByText('编辑组', { exact: true }).click()
    await expect(dialog.getByLabel('组名')).toHaveValue('Links')
    await expect(slot(0)).toHaveAttribute('title', 'Wheel Docs')
    await dialog.getByText('放弃', { exact: true }).click()
    await dialog.locator('header .save').click()
    await expect(dialog).not.toBeAttached()
    await host.evaluate(async (saved) => {
      await (window as any).ztools.dbPut('super-panel-wheel-v1', saved)
    }, saved)
    // A dismissed editor must not become the first compositor frame of the next summon.
    await btn.click()
    await expect(slot(2)).toHaveAttribute('title', 'Wheel Docs')
    await slot(2).click()
    await dialog.getByText('移出', { exact: true }).click()
    const panelWindow = await app.browserWindow(panel)
    const closed = panel.waitForEvent('close', { timeout: 8000 })
    await panelWindow.evaluate((win) => {
      win.emit('blur')
    })
    await closed
    // A closed renderer can precede the native BrowserWindow closed event.
    await expect
      .poll(() => panelWindow.evaluate((win) => win.isDestroyed()), { timeout: 15000 })
      .toBe(true)
    const reopened = app.waitForEvent('window', { timeout: 20000 })
    await preparePanel(app)
    const fresh = await reopened
    expect(app.windows()).toHaveLength(3)
    await expect(fresh.locator('.super-panel')).toBeAttached()
    await expect(fresh.locator('.wheel-editor')).toHaveCount(0)
    await fresh.evaluate(() => (window as any).ztools.superPanelShowPinned())
    await expect(fresh.locator('.pinned-header')).toBeVisible()
    await expect(fresh.locator('.wheel-editor')).toHaveCount(0)
    expect(await host.evaluate(() => (window as any).ztools.dbGet('super-panel-wheel-v1'))).toEqual(
      saved
    )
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
