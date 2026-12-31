import { expect, test, _electron as electron } from './managed-test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const projectRoot = path.resolve(__dirname, '../..')
test.use({ screenshot: 'off', trace: 'off' })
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
    const guide = host.locator('.feature-guide')
    await expect(guide).toBeAttached()
    await host.locator('.search-input').fill('1+2')
    await expect(guide).toHaveCount(0)
    await expect(host.locator('.scrollable-content > :first-child')).toHaveClass(
      /quick-calculation/
    )
    await host.locator('.search-input').fill('')
    await guide.getByText('知道了').dispatchEvent('click')
    await expect(guide).toHaveCount(0)
    await host.locator('.search-input').fill('1+2')
    await host.locator('.search-input').fill('')
    await expect(guide).toHaveCount(0)
    await host.reload()
    await expect(guide).toBeAttached()
    await guide.getByText('不再显示').dispatchEvent('click')
    await host.reload()
    await expect(host.locator('.search-input')).toBeAttached()
    await expect(guide).toHaveCount(0)
    const editor = host.locator('.search-input')
    await editor.fill('abcd')
    await editor.evaluate((el: HTMLInputElement) => el.setSelectionRange(2, 2))
    await editor.press('Shift+ArrowLeft')
    expect(
      await editor.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])
    ).toEqual([1, 2])
    await editor.fill('')
    const fixtures = Array.from({ length: 32 }, (_, i) => ({
      name: 'Sample ' + i,
      icon: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="18" height="18"%3E%3C/svg%3E',
      path: 'C:/Fixture/App' + i + '.exe',
      installedAtMs: Date.now() - 1000 + i,
      aliases: ['Alias ' + i],
      previousLaunchPaths: i === 0 ? ['C:/Retired/old.lnk'] : []
    }))
    await app.evaluate(({ ipcMain }, apps) => {
      // Keep all launches inside the test process.
      ipcMain.removeHandler('get-apps')
      ipcMain.handle('get-apps', () => apps.slice(0, 31))
      const launches: unknown[] = []
      ipcMain.removeHandler('launch')
      ipcMain.handle('launch', (_, request) => {
        launches.push({ name: request.name, clicked: request.appClick })
        return { success: true }
      })
      ;(globalThis as any).fixtureLaunches = launches
    }, fixtures)
    await host.evaluate(async () => {
      await window.ztools.dbPut('settings-general', {
        searchMode: 'aggregate',
        recentRows: 3,
        installedRows: 1,
        frequentRows: 2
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
    const launches = () => app.evaluate(() => (globalThis as any).fixtureLaunches)
    const strip = grid.locator('.home-strip')
    await expect(items.first().locator('img')).toHaveAttribute('fetchpriority', 'high')
    const toggle = grid.locator('.expand-btn-text')
    await toggle.dispatchEvent('click')
    await expect(items).toHaveCount(31)
    await expect
      .poll(() =>
        items
          .last()
          .locator('img')
          .evaluate((img: HTMLImageElement) => img.naturalWidth)
      )
      .toBe(18)
    await toggle.dispatchEvent('click')
    await expect(items).toHaveCount(9)
    // A hidden window may still have its initial search-bar-only height.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(800, 550)
    )
    await expect
      .poll(() =>
        strip.evaluate((el) => {
          const r = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(r.x + r.width * 0.72, r.y + 25))
        })
      )
      .toBe(true)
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
    await host.mouse.click(bounds.x + pitch * 1.2, y)
    await expect.poll(launches).toEqual([{ name: 'Sample 28', clicked: true }])
    await host.evaluate(async (apps) => {
      await window.ztools.dbPut(
        'command-history',
        apps.map((app, i) => ({
          ...app,
          type: 'direct',
          subType: 'app',
          useCount: 50 - i,
          lastUsed: i + 1
        }))
      )
    }, fixtures)
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.send('history-changed')
    )
    await title.dispatchEvent('click')
    await expect(title).toHaveText('最常使用')
    await expect(items).toHaveCount(18)
    await expect(items.first()).toHaveAttribute('title', 'Sample 0')
    await title.dispatchEvent('click')
    await expect(title).toHaveText('最近使用')
    // A catalog-only update must remove a recent app even when its history entry survives.
    await expect(items.first()).toHaveAttribute('title', 'Sample 0')
    await app.evaluate(({ BrowserWindow, ipcMain }, apps) => {
      ipcMain.removeHandler('get-apps')
      ipcMain.handle('get-apps', () => apps.slice(1, 30))
      BrowserWindow.getAllWindows()[0].webContents.send('apps-changed')
    }, fixtures)
    await expect(items.first()).toHaveAttribute('title', 'Sample 1')
    await expect(grid.locator('[title="Sample 0"]')).toHaveCount(0)
    await title.dispatchEvent('click')
    await expect(title).toHaveText('最新安装')
    await expect(items.first()).toHaveAttribute('title', 'Sample 29')
    await title.dispatchEvent('click')
    await expect(title).toHaveText('最常使用')
    await expect(items.first()).toHaveAttribute('title', 'Sample 1')
    await expect(grid.locator('[title="Sample 0"]')).toHaveCount(0)
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((w) => w.isVisible())
      )
    ).toBe(false)
  } finally {
    await app.close()
    await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 5 })
  }
})
