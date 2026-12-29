import { test, _electron as electron } from '../e2e/managed-test'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Only the dedicated local verification command selects this deliberately failing fixture.
test('isolated lifecycle probe', async () => {
  test.setTimeout(90000)
  const root = path.resolve(__dirname, '../..')
  const dir = test.info().outputPath('probe')
  fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true })
  const app = await electron.launch({
    args: [root],
    cwd: root,
    env: {
      ...process.env,
      ZTOOLS_E2E: '1',
      ZTOOLS_BACKGROUND_TEST: '1',
      ZTOOLS_DATA_ROOT: dir,
      ZTOOLS_LEGACY_USER_DATA_PATH: path.join(dir, 'legacy'),
      ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
    }
  })
  await app.firstWindow()
  const pid = await app.evaluate(({ BrowserWindow }) => {
    if (BrowserWindow.getAllWindows().some((w) => w.isVisible()))
      throw Error('Unexpected visible window')
    return process.pid
  })
  const base = test.info().project.outputDir
  fs.writeFileSync(
    path.join(base, 'ready.json'),
    JSON.stringify({ pid, wrapper: app.process().pid, worker: process.pid, runner: process.ppid })
  )
  while (!fs.existsSync(path.join(base, 'continue'))) await delay(80)
  switch (process.env.ZTOOLS_PROBE_MODE) {
    case 'normal':
      await app.close()
      break
    case 'failure':
      throw Error('intentional fixture failure')
    case 'timeout':
      test.setTimeout(500)
      await delay(120000)
      break
    case 'worker':
      return process.exit(72)
    case 'unresponsive':
      // Occupy only the isolated app's event loop, without consuming CPU.
      void app
        .evaluate(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 45000))
        .catch(() => {})
      await delay(300)
      throw Error('intentional unresponsive host')
    default:
      throw Error('Unknown lifecycle case')
  }
})
