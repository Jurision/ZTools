import { test as base, _electron, type ElectronApplication, type TestInfo } from '@playwright/test'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'

let evidence = ''
let failure = ''
const apps = new Set<ElectronApplication>()

/**
 * Enrol this worker before any test process starts. The job is never shared with the runner.
 * @param info Current isolated test output location.
 * @returns Resolves once the child process boundary is enforced.
 * @throws When the guard cannot be installed or its handshake times out.
 */
async function guard(info: TestInfo): Promise<void> {
  if (process.platform !== 'win32' || evidence) return
  if (!process.send || !process.env.TEST_WORKER_INDEX) throw Error('Expected Playwright worker IPC')
  // Keep evidence outside individual passing test folders, which Playwright may discard.
  const dir = path.join(info.project.outputDir, 'worker-jobs')
  fs.mkdirSync(dir, { recursive: true })
  evidence = path.join(dir, process.pid + '-' + randomUUID() + '.log')
  const errors = fs.openSync(evidence + '.err', 'wx')
  const agent = spawn(
    'pwsh.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-File',
      path.join(__dirname, 'worker-job.ps1'),
      '-Worker',
      String(process.pid),
      '-Runner',
      String(process.ppid),
      '-Evidence',
      evidence
    ],
    { windowsHide: true, stdio: ['ignore', 'ignore', errors] }
  )
  fs.closeSync(errors)
  agent.once('error', (error) => {
    failure = error.message
  })
  agent.once('exit', (code) => {
    failure = 'guard exit ' + code
  })
  // The observer must outlive the worker without keeping its event loop alive.
  agent.unref()
  await waitForRecord(' ready ', 0)
}

/**
 * Poll only this worker's private log, never process lists or global debugging ports.
 * @param marker Expected stage.
 * @param offset Index immediately after earlier evidence.
 * @returns Newly appended log segment.
 * @throws If setup or verification cannot be confirmed.
 */
async function waitForRecord(marker: string, offset: number): Promise<string> {
  const end = Date.now() + 12000
  while (Date.now() < end && !failure) {
    const log = fs.existsSync(evidence) ? fs.readFileSync(evidence, 'utf8').slice(offset) : ''
    if (log.includes(marker)) return log
    await delay(50)
  }
  throw Error('Windows test job unavailable: ' + (failure || marker) + ' ' + evidence)
}

/**
 * Preserve the Playwright API and track successfully connected apps for orderly shutdown.
 * @param options Playwright launch options from the existing test.
 * @returns The original application connection.
 * @throws If the guard is unavailable or Electron fails to launch.
 */
async function launch(
  options: Parameters<typeof _electron.launch>[0]
): Promise<ElectronApplication> {
  if (process.platform === 'win32' && (!evidence || failure))
    throw Error('Unguarded Electron launch')
  const app = await _electron.launch(options)
  apps.add(app)
  app.once('close', () => apps.delete(app))
  if (evidence)
    fs.appendFileSync(
      evidence,
      new Date().toISOString() + ' launch wrapper=' + app.process().pid + '\n'
    )
  return app
}
const guarded = { launch }
export { guarded as _electron }

/**
 * Request normal closure first. A failed verification makes Playwright retire this worker.
 * @param info Test identity for the local lifecycle evidence.
 * @returns Resolves when no test descendants remain.
 * @throws If the observer fails or the worker still owns a child process.
 */
async function drain(info: TestInfo): Promise<void> {
  const remaining = [...apps]
  apps.clear()
  if (remaining.length)
    await Promise.race([Promise.allSettled(remaining.map((app) => app.close())), delay(2000)])
  if (!evidence) return
  // The observer owns the only job handle. Never use PID/name-based cleanup.
  const offset = fs.readFileSync(evidence, 'utf8').length
  fs.appendFileSync(
    evidence,
    new Date().toISOString() + ' test=' + info.testId + ' status=' + info.status + '\n'
  )
  fs.writeFileSync(evidence + '.check', '', { flag: 'wx' })
  const record = await waitForRecord(' check ', offset)
  if (!/ check active=1\r?$/m.test(record)) throw Error('Unexpected live descendants: ' + evidence)
}

export const test = base.extend<{ electronBoundary: void }>({
  electronBoundary: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires a fixture destructuring pattern.
    async ({}, use, info) => {
      await guard(info)
      try {
        await use()
      } finally {
        await drain(info)
      }
    },
    { auto: true, timeout: 30000 }
  ]
})
