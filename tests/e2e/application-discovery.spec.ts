import { expect, test, _electron as electron } from './managed-test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isSearchCommandVisible, normalizeSearchSources } from '../../src/shared/searchSources'
import { deduplicateApplications } from '../../src/shared/applicationIdentity'
import {
  annotateApplicationChoices,
  applicationTooltip,
  inlineApplicationDetail
} from '../../src/shared/applicationPresentation'

const projectRoot = path.resolve(__dirname, '../..')
test.use({ screenshot: 'off', trace: 'off' })

test('final application grid preserves one installed product per row across names and refreshes', async () => {
  test.setTimeout(240_000)
  // A read-only diagnostic may supply an ignored snapshot; this test never opens the live profile.
  const snapshot = process.env.ZTOOLS_APP_REPLAY_PATH
    ? JSON.parse(
        (await fs.readFile(process.env.ZTOOLS_APP_REPLAY_PATH, 'utf8')).replace(/^\uFEFF/, '')
      )
    : {
        apps: deduplicateApplications([
          {
            name: '星云',
            path: 'C:/Fixture/星云.lnk',
            targetPath: 'D:/Fixture/Nebula.exe',
            aliases: [
              'Nebula',
              'Nebula 2.0',
              'Nebula Professional Application with a Long Registered Name'
            ],
            sourcePaths: ['D:/Fixture/app/Nebula.exe'],
            launchSignature: 'default',
            argumentSignature: 'default'
          },
          {
            name: '星云工作',
            path: 'C:/Fixture/星云工作.lnk',
            targetPath: 'D:/Fixture/Work.exe',
            launchSignature: 'default'
          },
          { name: 'Other Version', path: 'D:/Other/Nebula.exe' },
          {
            name: 'Fixture Game',
            path: 'C:/Start/Game.lnk',
            targetPath: 'D:/Game/launcher.exe',
            targetPublisher: 'Fixture',
            targetProductName: 'Fixture Game',
            launchSignature: 'default',
            argumentSignature: 'default'
          },
          {
            name: 'Fixture Game',
            path: 'C:/Start/Platform.lnk',
            targetPath: 'D:/Platform/launcher.exe',
            targetPublisher: 'Fixture',
            targetProductName: 'Fixture Launcher',
            launchSignature: 'host',
            argumentSignature: 'game'
          },
          {
            name: 'Fixture Web',
            path: 'uwp:store!App',
            webApplicationIdentity: 'stable',
            webApplicationStore: true
          },
          { name: 'Fixture Web', path: 'uwp:browser!App', webApplicationIdentity: 'stable' },
          { name: 'Fixture Web', path: 'uwp:dev!App', webApplicationIdentity: 'dev' },
          { name: 'ZTools', path: 'D:/Fixture/Original/ZTools.exe' },
          { name: 'ZTools', path: 'D:/Fixture/Development/ZTools.exe' }
        ]),
        hiddenApplicationPaths: ['D:/Fixture/Original/ZTools.exe'],
        local: [{ name: 'Nebula', path: 'D:/Fixture/app/Nebula.exe' }]
      }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-application-grid-'))
  const legacy = path.join(root, 'legacy')
  await fs.mkdir(legacy)
  const app = await electron.launch({
    args: [projectRoot],
    cwd: projectRoot,
    env: {
      ...process.env,
      ZTOOLS_E2E: '1',
      ZTOOLS_BACKGROUND_TEST: '1',
      ZTOOLS_DATA_ROOT: root,
      ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
      ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
    }
  })
  let queries = 0
  try {
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    await app.evaluate(({ ipcMain }, data) => {
      const effects = { launches: 0, translations: 0, clipboardReads: 0 }
      ;(globalThis as any).__applicationAudit = effects
      ;(globalThis as any).__applicationMenus = []
      for (const name of [
        'get-apps',
        'local-shortcuts:get-all',
        'launch',
        'search:translate-input',
        'file-search:query',
        'get-last-copied-content',
        'pin-windows-application',
        'show-context-menu'
      ])
        ipcMain.removeHandler(name)
      ipcMain.handle('get-apps', () => data.apps)
      ipcMain.handle('pin-windows-application', (_event, path, destination) => {
        return `pin-test:${destination}:${path}`
      })
      ipcMain.handle('show-context-menu', (event, items) => {
        ;(globalThis as any).__menuOwner = event.sender.id
        ;(globalThis as any).__applicationMenus.push(items)
        return null
      })
      ipcMain.handle('local-shortcuts:get-all', () => data.local)
      ipcMain.handle('launch', () => {
        effects.launches++
        return true
      })
      ipcMain.handle('search:translate-input', () => {
        effects.translations++
        return { text: 'unexpected request' }
      })
      ipcMain.handle('file-search:query', () => ({ status: 'ok', total: 0, items: [] }))
      ipcMain.handle('get-last-copied-content', () => {
        effects.clipboardReads++
        return null
      })
    }, snapshot)
    await host.reload()
    await expect(host.locator('.search-input')).toBeAttached()
    const searchSources = normalizeSearchSources({
      hiddenApplicationPaths: snapshot.hiddenApplicationPaths || []
    })
    await app.evaluate(({ BrowserWindow }, sources) => {
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send('update-search-sources', sources)
    }, searchSources)
    const visible = annotateApplicationChoices(snapshot.apps).filter((entry: any) =>
      isSearchCommandVisible({ ...entry, type: 'direct', subType: 'app' }, searchSources)
    )
    const names = new Map<string, number>()
    for (const entry of visible) names.set(entry.name, (names.get(entry.name) || 0) + 1)
    const probes = new Map<string, string>()
    for (const entry of visible)
      for (const label of [entry.name, ...(entry.aliases || [])])
        if (label.trim()) probes.set(label, entry.name)
    for (const [query, name] of probes) {
      await host.evaluate((value) => {
        const field = document.querySelector('.search-input') as HTMLInputElement
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          field,
          value
        )
        field.dispatchEvent(new Event('input', { bubbles: true }))
      }, query)
      const rows = host.locator('.app-item, .list-item').and(host.getByLabel(name, { exact: true }))
      if (query === name)
        await expect(rows, `query ${query}: canonical row ${name}`).toHaveCount(names.get(name)!)
      else
        await expect
          .poll(
            async () => {
              const count = await rows.count()
              return count >= 1 && count <= names.get(name)!
            },
            { message: `alias ${query}: canonical row ${name}` }
          )
          .toBe(true)
      if (query === name && names.get(name)! > 1) {
        const descriptions = await rows.evaluateAll((nodes) =>
          nodes.map(
            (node) =>
              node.querySelector('.application-detail')?.textContent ||
              node.getAttribute('title')?.split('\n').slice(1).join('\n') ||
              ''
          )
        )
        expect(descriptions.length, `missing source detail for ${name}`).toBe(names.get(name))
        expect(
          new Set(descriptions.map((text) => text.trim())).size,
          `indistinguishable sources for ${name}`
        ).toBe(names.get(name))
        expect(descriptions.every((text) => text.trim().length > 0)).toBe(true)
      }
      if (query === name) {
        const expected = visible.filter((entry: any) => entry.name === name)
        for (let index = 0; index < expected.length; index++) {
          const variants = (expected[index] as any).launchVariants
          if (!variants?.length || variants.length < 2) continue
          const row =
            expected.length < 2
              ? rows
              : inlineApplicationDetail(expected[index])
                ? rows.filter({
                    has: host.getByText(inlineApplicationDetail(expected[index])!, { exact: true })
                  })
                : rows.and(host.getByTitle(applicationTooltip(expected[index]), { exact: true }))
          await expect(row).toHaveCount(1)
          await row.evaluate((element) =>
            element.dispatchEvent(
              new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
            )
          )
          await expect
            .poll(() => app.evaluate(() => (globalThis as any).__applicationMenus.length))
            .toBeGreaterThan(0)
          const menu = await app.evaluate(() => (globalThis as any).__applicationMenus.pop())
          if (process.platform === 'win32' && !process.env.ZTOOLS_APP_REPLAY_PATH) {
            for (const [destination, label] of [
              ['start', '固定到开始菜单'],
              ['taskbar', '固定到任务栏']
            ]) {
              const action = menu.find((item: any) => item.label === label)
              expect(JSON.parse(action.id.slice('pin-windows:'.length))).toEqual({
                path: expected[index].path,
                destination
              })
              await app.evaluate(
                ({ webContents }, id) =>
                  webContents
                    .fromId((globalThis as any).__menuOwner)!
                    .send('context-menu-command', id),
                action.id
              )
              await expect(
                host
                  .getByRole('status')
                  .filter({ hasText: `pin-test:${destination}:${expected[index].path}` })
              ).toBeAttached()
            }
          }
          const actions = menu.find((item: any) => item.label === '其他启动方式')?.submenu
          expect(
            actions
              ?.map((item: any) => JSON.parse(item.id.replace('launch-app-variant:', '')).path)
              .sort()
          ).toEqual(variants.map((variant: any) => variant.path).sort())
        }
      }
      queries++
    }
    // Check user-reported queries against final visible titles, not just cache identity counts.
    const expectedQueries: Record<string, string[]> =
      snapshot.expectedQueries ||
      (process.env.ZTOOLS_APP_REPLAY_PATH
        ? { dou: ['抖音', '豆包', '豆包工作'] }
        : {
            'Fixture Web': ['Fixture Web', 'Fixture Web'],
            'Fixture Game': ['Fixture Game'],
            ZTools: ['ZTools']
          })
    for (const [query, expected] of Object.entries(expectedQueries)) {
      await host.evaluate((value) => {
        const field = document.querySelector('.search-input') as HTMLInputElement
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          field,
          value
        )
        field.dispatchEvent(new Event('input', { bubbles: true }))
      }, query)
      await expect
        .poll(() =>
          host
            .locator('.app-item, .list-item')
            .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')).sort())
        )
        .toEqual([...expected].sort())
    }
    if (!process.env.ZTOOLS_APP_REPLAY_PATH) {
      // Exercise installs/uninstalls through the renderer's real apps-changed refresh path.
      for (const installations of [1, 3, 2]) {
        const added = Array.from({ length: installations }, (_, index) =>
          ['Desktop', 'Start'].map((source) => ({
            name: 'Fixture Multi',
            path: `C:/Fixture/${source}/${index}.lnk`,
            targetPath: `D:/Fixture/Install-${index}/Multi.exe`,
            targetVersion: '1.0',
            argumentSignature: 'default',
            launchSignature: 'default'
          }))
        ).flat()
        await app.evaluate(
          ({ ipcMain, BrowserWindow }, entries) => {
            ipcMain.removeHandler('get-apps')
            ipcMain.handle('get-apps', () => entries)
            for (const window of BrowserWindow.getAllWindows())
              window.webContents.send('apps-changed')
          },
          [...snapshot.apps, ...added]
        )
        await host.evaluate(() => {
          const input = document.querySelector('.search-input') as HTMLInputElement
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
            input,
            'Fixture Multi'
          )
          input.dispatchEvent(new Event('input', { bubbles: true }))
        })
        const rows = host
          .locator('.app-item, .list-item')
          .and(host.getByLabel('Fixture Multi', { exact: true }))
        await expect(rows).toHaveCount(installations)
        if (installations > 1) {
          // Generated versions must distinguish parallel installations on hover, never below icons.
          await expect(rows.locator('.application-detail')).toHaveCount(0)
          const details = await rows.evaluateAll((nodes) =>
            nodes.map((node) => node.getAttribute('title'))
          )
          expect(new Set(details).size).toBe(installations)
          expect(details.every((text) => text?.includes('版本 1.0'))).toBe(true)
          expect((await rows.allTextContents()).some((text) => text.includes('版本'))).toBe(false)
        }
      }
    }
    expect(
      await app.evaluate(({ BrowserWindow, app }) => ({
        effects: (globalThis as any).__applicationAudit,
        visible: BrowserWindow.getAllWindows().some((window) => window.isVisible()),
        focused: !!BrowserWindow.getFocusedWindow(),
        root: app.getPath('userData')
      }))
    ).toEqual({
      effects: { launches: 0, translations: 0, clipboardReads: 0 },
      visible: false,
      focused: false,
      root
    })
    console.log(
      `Application grid audit: ${visible.length} entries, ${queries} name/alias searches; no desktop input or external requests.`
    )
  } finally {
    await app.close()
  }
})
