import { open } from 'lmdb'
import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')

test('background source runtime keeps host and settings plugin hidden', async () => {
  test.setTimeout(90_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-background-runtime-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  await fs.mkdir(legacyRoot)
  let application: ElectronApplication | undefined
  try {
    application = await electron.launch({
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
    const page = await application.firstWindow()
    await expect(page.locator('.search-input')).toBeAttached()
    expect(
      await application.evaluate(({ BrowserWindow, app, globalShortcut }) => ({
        visible: BrowserWindow.getAllWindows().some((window) => window.isVisible()),
        focused: BrowserWindow.getFocusedWindow() !== null,
        root: app.getPath('userData'),
        registered: globalShortcut.isRegistered('Alt+Space')
      }))
    ).toEqual({ visible: false, focused: false, root: dataRoot, registered: false })

    // Exercise the actual blur callback with partial native data, without moving OS focus.
    if (process.platform === 'win32') {
      expect(
        await application.evaluate(({ BrowserWindow, app }) => {
          const localRequire = process
            .getBuiltinModule('module')
            .createRequire(app.getAppPath() + '/package.json')
          const native = localRequire('./resources/lib/win/ztools_native.node')
          const window = BrowserWindow.getAllWindows()[0]
          const originalRead = native.getActiveWindow
          const originalVisible = window.isVisible
          const originalE2E = process.env.ZTOOLS_E2E
          let reads = 0
          try {
            native.getActiveWindow = () => {
              reads++
              return { pid: 987654, hwnd: 123 }
            }
            // The native window stays hidden; only the guard's visibility query is simulated.
            window.isVisible = () => true
            // Bypass only the E2E blur exemption for this synchronous event. The separate
            // BACKGROUND_TEST flag still blocks focus/show, and no startup code is rerun.
            process.env.ZTOOLS_E2E = '0'
            window.emit('blur')
            return reads
          } finally {
            native.getActiveWindow = originalRead
            window.isVisible = originalVisible
            process.env.ZTOOLS_E2E = originalE2E
          }
        })
      ).toBeGreaterThan(0)
    }

    // Verify that search IPC and actual icon protocol still respond after the focus transition.
    const fixtureIcon = path.join(dataRoot, 'fixture-icon.png')
    const png = await application.evaluate(({ nativeImage }) =>
      nativeImage
        .createFromBitmap(Buffer.from([0, 0, 255, 255]), { width: 1, height: 1 })
        .toPNG()
        .toString('base64')
    )
    await fs.writeFile(fixtureIcon, Buffer.from(png, 'base64'))
    const icon = `ztools-icon://${encodeURIComponent(fixtureIcon)}`
    await application.evaluate(({ ipcMain }, icon) => {
      ipcMain.removeHandler('get-apps')
      ipcMain.handle('get-apps', () => [
        { name: 'Focus Fixture', path: 'C:/Fixture/test.exe', icon }
      ])
    }, icon)
    await page.reload()
    await expect(page.locator('.search-input')).toBeAttached()
    await page.locator('.search-input').fill('Focus Fixture')
    await expect(page.locator('.app-item').filter({ hasText: 'Focus Fixture' })).toHaveCount(1)
    await expect
      .poll(() =>
        page
          .locator('.app-item img')
          .evaluateAll((images) =>
            images.some(
              (image) =>
                (image as HTMLImageElement).src.startsWith('ztools-icon:') &&
                (image as HTMLImageElement).complete &&
                (image as HTMLImageElement).naturalWidth > 0
            )
          )
      )
      .toBe(true)
    expect(
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(false)

    // Exercise the real settings launch path without clicks or OS focus activation.
    await page.evaluate(() => (window as any).ztools.openSettings())
    await expect
      .poll(
        () =>
          application!.evaluate(({ webContents }) =>
            webContents
              .getAllWebContents()
              .some((contents) => contents.getURL().startsWith('http://127.0.0.1:15177'))
          ),
        { timeout: 30_000 }
      )
      .toBe(true)
    expect(
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(false)
  } finally {
    await application?.close()
  }
})

// Use the local paper when available. CI exercises the same detached host with an independent fixture.
test('settings renders alongside a detached plugin without resetting its material', async () => {
  test.setTimeout(90_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-detached-settings-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  await fs.mkdir(legacyRoot)
  const paper = path.join(projectRoot, '.local-work/plugins/calculation-paper-next')
  const hasPaper = await fs.access(path.join(paper, 'plugin.json')).then(
    () => true,
    () => false
  )
  const plugin = hasPaper ? paper : path.join(dataRoot, 'plugins', 'detached-fixture')
  if (!hasPaper) {
    await fs.mkdir(plugin, { recursive: true })
    await fs.writeFile(
      path.join(plugin, 'plugin.json'),
      JSON.stringify({
        name: 'detached-fixture',
        title: 'Detached',
        version: '1.0.0',
        main: 'index.html',
        features: [{ code: 'calc', explain: 'Detached', cmds: ['Test'] }]
      })
    )
    await fs.writeFile(path.join(plugin, 'index.html'), '<textarea>fixture</textarea>')
  }
  const manifest = JSON.parse(await fs.readFile(path.join(plugin, 'plugin.json'), 'utf8'))
  const device = path.join(dataRoot, 'lmdb/device')
  await fs.mkdir(device, { recursive: true })
  const env = open({ path: device, maxDbs: 6, encoding: 'binary', compression: false })
  const db = env.openDB<string>({ name: 'main', encoding: 'string' })
  for (const [key, data] of Object.entries({
    plugins: [{ ...manifest, path: plugin, isDevelopment: false, storageKind: 'directory' }],
    'auto-detach-plugin': [manifest.name],
    'settings-general': { windowMaterial: 'mica' }
  })) {
    db.putSync('ZTOOLS/' + key, JSON.stringify({ _id: 'ZTOOLS/' + key, _rev: '1-test', data }))
  }
  await env.close()
  const app = await electron.launch({
    args: [projectRoot],
    cwd: projectRoot,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((e): e is [string, string] => !!e[1])
      ),
      ZTOOLS_E2E: '1',
      ZTOOLS_BACKGROUND_TEST: '1',
      ZTOOLS_TEST_DETACHED: '1',
      ZTOOLS_DATA_ROOT: dataRoot,
      ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
      ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
    }
  })
  try {
    const host = await app.firstWindow()
    await expect(host.locator('.search-input')).toBeAttached()
    const hostId = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].id)
    await host.evaluate(
      (plugin) =>
        (window as any).ztools.launch({
          path: plugin,
          type: 'plugin',
          featureCode: 'calc',
          name: 'Detached',
          param: { code: 'calc', type: 'text', payload: '' }
        }),
      plugin
    )
    // Both native hosts must exist and the detached plugin must be usable before entering settings.
    await expect
      .poll(
        () =>
          app.evaluate(async ({ BrowserWindow }, id) => {
            const detached = BrowserWindow.getAllWindows().find(
              (w) => w.id !== id && w.webContents.getURL().includes('detached-titlebar')
            )
            const content = (detached?.contentView.children[0] as Electron.WebContentsView)
              ?.webContents
            return content?.executeJavaScript("!!document.querySelector('textarea')")
          }, hostId),
        { timeout: 25000 }
      )
      .toBe(true)
    const detachedId = await app.evaluate(({ BrowserWindow }, id) => {
      const win = BrowserWindow.getAllWindows().find(
        (w) => w.id !== id && w.webContents.getURL().includes('detached-titlebar')
      )!
      const original = win.setBackgroundMaterial.bind(win)
      ;(win as any).materialCalls = []
      win.setBackgroundMaterial = (m) => {
        ;(win as any).materialCalls.push(m)
        original(m)
      }
      return win.id
    }, hostId)
    /**
     * Check the attached settings body and menu, not just a loaded plugin URL.
     * @returns Resolves after the settings controls have a nonempty layout.
     */
    const ready = async () => {
      await expect
        .poll(
          () =>
            app.evaluate(async ({ BrowserWindow }, id) => {
              const view = BrowserWindow.fromId(id)?.contentView
                .children[0] as Electron.WebContentsView
              if (
                !view?.getVisible() ||
                view.getBounds().height < 100 ||
                !view.webContents.getURL().startsWith('http://127.0.0.1:15177')
              )
                return false
              return view.webContents.executeJavaScript(
                `document.querySelector('.setting-hone-menu')?.offsetWidth>0 && document.querySelector('.setting-hone-content .setting-item')?.offsetHeight>0 && document.body.innerText.includes('呼出快捷键')`
              )
            }, hostId),
          { timeout: 20000 }
        )
        .toBe(true)
    }
    for (let i = 0; i < 3; i++) {
      await host.evaluate(() => (window as any).ztools.openSettings())
      await ready()
      if (i === 2) break
      if (i === 0) await host.evaluate(() => (window as any).ztools.hidePlugin())
      else
        await app.evaluate(({ BrowserWindow }, id) => {
          const view = BrowserWindow.fromId(id)!.contentView.children[0] as Electron.WebContentsView
          view.webContents.emit(
            'before-input-event',
            { preventDefault() {} },
            { type: 'keyDown', key: 'q', control: true }
          )
        }, hostId)
      await expect
        .poll(() =>
          app.evaluate(
            ({ BrowserWindow }, id) => BrowserWindow.fromId(id)!.contentView.children.length,
            hostId
          )
        )
        .toBe(0)
    }
    if (process.platform === 'win32') {
      /**
       * Inspect native material writes on the isolated detached host.
       * @returns Material changes since the plugin finished starting.
       */
      const calls = () =>
        app.evaluate(
          ({ BrowserWindow }, id) => (BrowserWindow.fromId(id) as any).materialCalls,
          detachedId
        )
      expect(await calls()).toEqual([])
      // 模拟原生子视图暂时不可见，单独发出主窗口 focus；不得依赖真正的桌面激活。
      await app.evaluate(({ BrowserWindow }, id) => {
        const win = BrowserWindow.fromId(id)!
        const view = win.contentView.children[0] as Electron.WebContentsView
        view.setVisible(false)
        win.emit('focus')
        // 显示期间插件可能重新测量内容，稍后的补绘不得用旧尺寸覆盖真实高度。
        const bounds = view.getBounds()
        view.setBounds({ ...bounds, height: 357 })
      }, hostId)
      await ready()
      await app.evaluate(async ({ BrowserWindow }, id) => {
        const win = BrowserWindow.fromId(id)!
        const view = win.contentView.children[0]
        await new Promise((resolve) => setTimeout(resolve, 120))
        if (view.getBounds().height !== 357) throw new Error('Repaint changed plugin height')
      }, hostId)
      // 用户主动改变材质仍需同步给独立窗口。
      await app.evaluate(async ({ BrowserWindow }, id) => {
        const view = BrowserWindow.fromId(id)!.contentView.children[0] as Electron.WebContentsView
        await view.webContents.executeJavaScript("window.ztools.internal.setWindowMaterial('none')")
      }, hostId)
      expect(await calls()).toEqual(['none'])
    }
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((w) => !w.isVisible() && !w.isFocused())
      )
    ).toBe(true)
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)!.close(), detachedId)
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }, id) => !!BrowserWindow.fromId(id), detachedId))
      .toBe(false)
    await ready()
  } finally {
    await app.close()
  }
})
