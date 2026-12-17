import { expect, test, _electron as electron } from '@playwright/test'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

test.use({ screenshot: 'off', trace: 'off' })
test('the real Windows launcher preserves EXE and shortcut working directories without showing UI', async () => {
  test.skip(process.platform !== 'win32')
  test.setTimeout(90000)
  const project = path.resolve(__dirname, '../..')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-launch-'))
  const compiler = path.join(
    process.env.SystemRoot!,
    'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
  )
  const directory = path.join(root, '应用 sample')
  const cwd = path.join(root, 'link cwd')
  const legacy = path.join(root, 'legacy')
  const binary = path.join(directory, 'LaunchProbe.exe')
  const shortcut = path.join(root, 'Launch Probe.lnk')
  const report = path.join(directory, 'reports.txt')
  const source = path.join(root, 'Probe.cs')
  try {
    for (const dir of [directory, cwd, legacy]) await fs.mkdir(dir)
    // This windowless fixture only records its own working directory to the temporary folder.
    await fs.writeFile(
      source,
      'using System; using System.IO; class Probe { static void Main(){ File.AppendAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"reports.txt"), Environment.CurrentDirectory + Environment.NewLine); } }'
    )
    await promisify(execFile)(compiler, ['/nologo', '/target:winexe', '/out:' + binary, source], {
      windowsHide: true
    })
    const app = await electron.launch({
      cwd: project,
      args: [project],
      env: {
        ...process.env,
        ZTOOLS_E2E: '1',
        ZTOOLS_BACKGROUND_TEST: '1',
        ZTOOLS_DATA_ROOT: root,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    try {
      const host = await app.firstWindow()
      await expect(host.locator('.search-input')).toBeAttached()
      expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(root)
      expect(
        await app.evaluate(
          ({ shell }, { shortcut, binary, cwd }) =>
            shell.writeShortcutLink(shortcut, 'create', { target: binary, cwd }),
          { shortcut, binary, cwd }
        )
      ).toBe(true)
      const reports = async () =>
        (await fs.readFile(report, 'utf8').catch(() => '')).split(/\r?\n/).filter(Boolean)
      // Use the normal preload and main-process IPC. Only these two local fixtures may launch.
      await host.evaluate(
        (file) => window.ztools.launch({ path: file, type: 'direct', name: 'Probe' }),
        binary
      )
      await expect.poll(reports).toEqual([directory])
      await host.evaluate(
        (file) => window.ztools.launch({ path: file, type: 'direct', name: 'Probe link' }),
        shortcut
      )
      await expect.poll(reports).toEqual([directory, cwd])
      expect(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().some((w) => w.isVisible() || w.isFocused())
        )
      ).toBe(false)
    } finally {
      await app.close()
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 })
  }
})
