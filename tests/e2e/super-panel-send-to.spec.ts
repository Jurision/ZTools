import { test, expect, _electron as electron } from '@playwright/test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(__dirname, '../..')
const run = promisify(execFile)

test('Explorer SendTo pins cold and warm selections without showing a window', async () => {
  test.skip(process.platform !== 'win32')
  test.setTimeout(90_000)
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-sendto-'))
  const legacy = path.join(tmp, 'legacy')
  const dir = path.join(tmp, '桌面 测试')
  const file = path.join(dir, '项目 & 内容.zpx')
  const shortcut = path.join(dir, '应用 快捷方式.lnk')
  const exe = path.join(tmp, 'ZTools.exe')
  const destination = path.join(tmp, '超级面板.lnk')
  const script = path.join(root, 'scripts/local/panel-send-to.ps1')
  const flag = '--ztools-send-to-panel'
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter((e): e is [string, string] => Boolean(e[1]))
    ),
    ZTOOLS_E2E: '1',
    ZTOOLS_BACKGROUND_TEST: '1',
    ZTOOLS_DATA_ROOT: path.join(tmp, 'data'),
    ZTOOLS_LEGACY_USER_DATA_PATH: legacy
  }
  await fs.mkdir(legacy)
  await fs.mkdir(dir)
  await fs.writeFile(file, 'Keep this file')
  const app = await electron.launch({ args: [root, flag, dir, file], cwd: root, env })
  try {
    const page = await app.firstWindow()
    await expect(page.locator('.search-input')).toBeAttached()
    const read = () => page.evaluate(() => (window as any).ztools.dbGet('super-panel-pinned'))
    await expect
      .poll(read)
      .toEqual([
        expect.objectContaining({ type: 'panel-folder', path: dir }),
        expect.objectContaining({ type: 'panel-file', path: file })
      ])
    const args = [
      '-NoProfile',
      '-File',
      script,
      '-Directory',
      tmp,
      '-ReleaseExe',
      exe,
      '-ReleasesRoot',
      tmp
    ]
    await run('pwsh', [...args, '-Action', 'Install'], { windowsHide: true })
    const command = await app.evaluate(
      ({ shell }, { destination, shortcut }) => {
        if (!shell.writeShortcutLink(shortcut, { target: process.execPath, args: '--fixture' }))
          throw Error('fixture link failed')
        return shell.readShortcutLink(destination)
      },
      { destination, shortcut }
    )
    expect(command.target.toLowerCase()).toBe(exe.toLowerCase())
    expect(command.args).toBe(flag)
    // An existing group and its custom label must survive repeated sends from Explorer.
    const [folderEntry, fileEntry] = await read()
    await page.evaluate((group) => (window as any).ztools.dbPut('super-panel-pinned', [group]), {
      isFolder: true,
      id: 'group',
      name: 'Group',
      items: [folderEntry, { ...fileEntry, panelName: 'Custom' }]
    })
    const electronExe = await app.evaluate(() => process.execPath)
    await run(
      electronExe,
      [root, command.args, file.toUpperCase(), shortcut, shortcut, path.join(tmp, 'missing')],
      { env, windowsHide: true }
    )
    await expect.poll(read).toEqual([
      expect.objectContaining({
        id: 'group',
        items: [folderEntry, { ...fileEntry, panelName: 'Custom' }]
      }),
      expect.objectContaining({ type: 'direct', path: shortcut })
    ])
    expect(await fs.readFile(file, 'utf8')).toBe('Keep this file')
    expect(await app.evaluate(({ shell }, p) => shell.readShortcutLink(p).args, shortcut)).toBe(
      '--fixture'
    )
    // Ordinary user-owned destinations must survive registration and removal.
    await fs.rename(destination, path.join(tmp, 'saved.lnk'))
    await fs.copyFile(shortcut, destination)
    await run('pwsh', [...args, '-Action', 'Install'], { windowsHide: true })
    const alternate = path.join(tmp, '超级面板 (ZTools).lnk')
    expect(await fs.stat(alternate)).toBeTruthy()
    await run('pwsh', [...args, '-Action', 'Remove'], { windowsHide: true })
    expect(await fs.readFile(destination)).toEqual(await fs.readFile(shortcut))
    await expect(fs.stat(alternate)).rejects.toThrow()
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((w) => w.isVisible() || w.isFocused())
      )
    ).toBe(false)
    expect(app.windows()).toHaveLength(1)
  } finally {
    await app.close()
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 3 })
  }
})
