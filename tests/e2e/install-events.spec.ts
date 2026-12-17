import { createHash } from 'node:crypto'
import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const projectRoot = path.resolve(__dirname, '../..')
test.use({ screenshot: 'off', trace: 'off' })

/**
 * Evaluate fixture-only DOM operations inside the real hidden settings WebContentsView.
 * @param app Isolated source Electron instance.
 * @param script Controlled test expression, never user data.
 * @returns The settings renderer result, or null until that view exists.
 */
async function inSettings(app: ElectronApplication, script: string): Promise<any> {
  return app.evaluate(async ({ webContents }, source) => {
    const settings = webContents
      .getAllWebContents()
      .find((contents) => contents.getURL().startsWith('http://127.0.0.1:15177'))
    return settings ? settings.executeJavaScript(source) : null
  }, script)
}

test('device journal drives the real home service, colors and general settings without showing a window', async () => {
  test.skip(process.platform !== 'win32')
  test.setTimeout(150000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-install-events-'))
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

    expect(await app.evaluate(({ app }) => [app.getPath('userData'), app.isPackaged])).toEqual([
      dataRoot,
      false
    ])
    const now = Date.now()
    // Keep the device-only fixture compatible with the stable executable fallback key.
    const rows = [
      ['New', 1],
      ['Earlier', 15],
      ['Last quarter', 55],
      ['Older', 150],
      ['Patch', 2],
      ['System', 1],
      ['Maintenance', 1]
    ] as const
    const apps = rows.map(([name], index) => ({
      name,
      path: index === 6 ? 'C:/Fixtures/uninstall.exe' : 'C:/Fixtures/app' + index + '.exe',
      installComponent: index === 5,
      targetVersion: index === 0 ? '2.0' : undefined
    }))
    const ledger = {
      format: 1,
      native: now,
      store: now,
      records: apps.map((entry, index) => ({
        keys: [
          createHash('sha256')
            .update('exe:' + entry.path.toLowerCase().replaceAll('/', '\\'))
            .digest('hex')
        ],
        store: false,
        detected: now - rows[index][1] * 86400000,
        ...(index === 4 ? { updated: now - 1000, from: '4.0', version: '4.1' } : {})
      }))
    }
    const extra = Array.from({ length: 11 }, (_, i) => ({
      name: 'More ' + i,
      path: 'C:/Fixtures/more' + i + '.exe'
    }))
    await host.evaluate(
      async ({ apps, ledger }) => {
        await window.ztools.dbPut('settings-general', { searchMode: 'aggregate', installedRows: 1 })
        await window.ztools.dbPut('cached-commands', apps)
        await window.ztools.dbPut('application-install-history-v1', ledger)
      },
      // 同名独立安装才有版本提示。另一个版本没有安装记录，不应进入最近列表。
      {
        apps: [...apps, ...extra, { name: 'New', path: 'D:/Other/New.exe', targetVersion: '1.0' }],
        ledger
      }
    )
    /**
     * Query the real commands:home handler without replacing any IPC or service methods.
     * @returns Current visible application names from the main process.
     */
    const names = (): Promise<string[] | undefined> =>
      host.evaluate(async () =>
        (await window.ztools.commands.getHome()).installedApps?.map((item) => item.name)
      )
    await expect.poll(names).toEqual(['New', 'Earlier'])
    // 通过真实预加载桥和 Worker 查询隔离目录，不得退回到宿主应用。
    const probe = await host.evaluate(async () => {
      const client = window.ztools.commands
      const result = await client.query({
        sessionId: 'isolated-apps',
        requestId: 1,
        intent: 'applications',
        context: { searchQuery: 'Earlier', pastedImage: null, pastedText: null, pastedFiles: null }
      })
      client.releaseSearch('isolated-apps', 1)
      return {
        error: result.error,
        names: result.bestSearchResults.map((item) => item.name),
        dynamic: result.mainPushCandidates.length
      }
    })
    expect(probe).toEqual({ error: undefined, names: ['Earlier'], dynamic: 0 })
    await host.reload()
    const title = host.locator('.mode-title')
    const grid = host.locator('.collapsible-section').filter({ has: title })
    const items = grid.locator('.app-item')
    await expect(title).toHaveText('最近使用')
    await title.dispatchEvent('click')
    await expect(title).toHaveText('最新安装')
    await expect(items).toHaveCount(2)
    await expect(items.first()).toHaveAttribute('title', /首次发现于[\s\S]*版本 2.0/)
    await expect(items.first()).not.toContainText('2.0')
    for (const [index, installDays] of [7, 30, 90, 0].entries()) {
      for (const showAppUpdates of [false, true]) {
        const prefs = { searchMode: 'aggregate', installedRows: 1, installDays, showAppUpdates }
        await host.evaluate(async (settings) => {
          await window.ztools.dbPut('settings-general', settings)
        }, prefs)
        const expected: string[] = rows.slice(0, index + 1).map(([name]) => name)
        if (showAppUpdates) expected.push('Patch')
        await expect.poll(names).toEqual(expected)
        await expect
          .poll(() =>
            items.evaluateAll((nodes) => nodes.map((el) => el.getAttribute('aria-label')))
          )
          .toEqual(expected)
        await expect(grid.locator('.updated-app')).toHaveCount(showAppUpdates ? 1 : 0)
      }
    }
    await expect(items.last()).toHaveAttribute('title', /发现更新[\s\S]*4.0 → 4.1/)
    await expect(items.last()).not.toContainText('4.0')
    for (const scheme of ['light', 'dark'] as const) {
      await host.emulateMedia({ colorScheme: scheme })
      await expect(items.last().locator('.app-name')).toHaveCSS(
        'color',
        scheme === 'dark' ? 'rgb(255, 189, 89)' : 'rgb(170, 88, 0)'
      )
    }
    // Keep a genuinely expanded strip expanded across filter-only changes.
    const extras = extra.map((entry) => ({
      keys: [
        createHash('sha256')
          .update('exe:' + entry.path.toLowerCase().replaceAll('/', '\\'))
          .digest('hex')
      ],
      detected: now - 2000,
      store: false
    }))
    await host.evaluate(
      async (history) => {
        await window.ztools.dbPut('application-install-history-v1', history)
      },
      { ...ledger, records: [...ledger.records, ...extras] }
    )
    await expect(items).toHaveCount(9)
    await grid.locator('.expand-btn-text').dispatchEvent('click')
    await expect(items).toHaveCount(16)
    await host.evaluate(async () => {
      await window.ztools.dbPut('settings-general', {
        searchMode: 'aggregate',
        installedRows: 1,
        installDays: 30,
        showAppUpdates: false
      })
    })
    await expect(items).toHaveCount(13)
    await host.evaluate(async () => {
      await window.ztools.dbPut('settings-general', {
        searchMode: 'aggregate',
        installedRows: 1,
        installDays: 0,
        showAppUpdates: true
      })
    })
    await expect(items).toHaveCount(16)
    // A late device-only write must propagate without changing cached commands or switching modes.
    await host.evaluate(
      async (history) => {
        await window.ztools.dbPut('application-install-history-v1', history)
      },
      { ...ledger, records: ledger.records.slice(1) }
    )
    await expect(items).toHaveCount(4)
    await expect(items.first()).toHaveAttribute('aria-label', 'Earlier')
    await host.evaluate(async () => {
      await window.ztools.dbPut('settings-general', { searchMode: 'aggregate' })
    })
    await expect(items).toHaveCount(1)
    // Open the actual built-in settings plugin. The isolated application keeps its host hidden.
    await host.locator('.search-input').fill('>通用设置')
    const openSettings = host
      .locator('.app-item, .list-item')
      .filter({ hasText: '通用设置' })
      .first()
    await expect(openSettings).toBeAttached({ timeout: 15000 })
    await openSettings.dispatchEvent('click')
    await expect
      .poll(
        () => inSettings(app, `Boolean(document.querySelector('[data-setting="install-days"]'))`),
        { timeout: 30000 }
      )
      .toBe(true)
    // Exercise each real row selector and verify the saved preferences independently.
    for (const [key, rows] of Object.entries({
      recentRows: 3,
      installedRows: 4,
      frequentRows: 1
    })) {
      await inSettings(
        app,
        `document.querySelector('[data-home-rows="${key}"] .dropdown-trigger').click()`
      )
      await inSettings(
        app,
        `document.querySelectorAll('[data-home-rows="${key}"] .dropdown-item')[${rows - 1}].click()`
      )
      await expect
        .poll(() =>
          host.evaluate(
            async (field) => (await window.ztools.dbGet('settings-general'))?.[field],
            key
          )
        )
        .toBe(rows)
    }
    expect(await host.evaluate(() => window.ztools.dbGet('settings-general'))).toMatchObject({
      recentRows: 3,
      installedRows: 4,
      frequentRows: 1
    })
    // Installation filters share the live home preferences IPC and must not reset row counts.
    expect(
      await inSettings(
        app,
        `document.querySelector('[data-setting="show-app-updates"] input').checked`
      )
    ).toBe(false)
    expect(
      await inSettings(
        app,
        `document.querySelector('[data-setting="install-days"] .dropdown-trigger').textContent`
      )
    ).toContain('30')
    await inSettings(
      app,
      `document.querySelector('[data-setting="show-app-updates"] input').click()`
    )
    await expect
      .poll(() =>
        host.evaluate(async () => (await window.ztools.dbGet('settings-general'))?.showAppUpdates)
      )
      .toBe(true)
    for (const [index, days] of [7, 30, 90, 0].entries()) {
      await inSettings(
        app,
        `document.querySelector('[data-setting="install-days"] .dropdown-trigger').click()`
      )
      await inSettings(
        app,
        `document.querySelectorAll('[data-setting="install-days"] .dropdown-item')[${index}].click()`
      )
      await expect
        .poll(() => host.evaluate(async () => await window.ztools.dbGet('settings-general')))
        .toMatchObject({
          installDays: days,
          showAppUpdates: true,
          recentRows: 3,
          installedRows: 4,
          frequentRows: 1
        })
    }

    await expect.poll(names).toEqual(['Earlier', 'Last quarter', 'Older', 'Patch'])
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((w) => w.isVisible() || w.isFocused())
      )
    ).toBe(false)
  } finally {
    await app.close()
    await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 5 })
  }
})
