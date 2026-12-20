// Windows-only smoke test. Compile a disposable host with no UI, data directory or actual launcher.
const { spawn, execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { once } = require('node:events')
const { setTimeout: sleep } = require('node:timers/promises')

/**
 * Exercise real Windows process exits and the same anonymous pipe as the launcher.
 * @returns {Promise<void>} Resolves after all isolated scenarios and cleanup.
 * @throws {Error} On compilation, timeout, unexpected restart or lost diagnostics.
 */
async function checkGuard() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-fixture-'))
  const bin = path.join(dir, 'resources', 'app.asar.unpacked', 'out', 'main')
  const host = path.join(dir, 'ZTools.exe')
  const exe = path.join(bin, 'RuntimeGuard.exe')
  const journal = path.join(dir, 'runtime-recovery.jsonl')
  const restart = path.join(dir, 'restarted')
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
  try {
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'fixture.cs'),
      `
using System;
using System.IO;
using System.Threading;
class Fixture {
  static int Main(string[] args) {
    if (args.Length == 0) {
      File.WriteAllText("restarted", Environment.GetEnvironmentVariable("ZTOOLS_RECOVERED"));
      return 0;
    }
    for(int i=0;i<500 && !File.Exists("go");i++) Thread.Sleep(20);
    return Int32.Parse(args[0]);
  }
}`
    )
    for (const [out, src] of [
      [host, path.join(dir, 'fixture.cs')],
      [exe, path.join(__dirname, 'RuntimeGuard.cs')]
    ]) {
      execFileSync(csc, ['/nologo', '/target:winexe', '/out:' + out, src], { windowsHide: true })
    }
    for (const [mode, code, recovered, expected] of [
      ['clean', 0, false, ['armed', 'unannounced-clean-exit']],
      ['accepted-quit', 19, false, ['armed']],
      ['crash', 23, false, ['armed', 'unexpected-exit', 'restart-requested']],
      ['repeat', 29, true, ['armed', 'unexpected-exit', 'restart-limited']]
    ]) {
      // A ready marker prevents a slow build agent from racing the fake host.
      for (const file of [journal, restart, path.join(dir, 'go')]) fs.rmSync(file, { force: true })
      const fake = spawn(host, [String(code)], { cwd: dir, windowsHide: true, stdio: 'ignore' })
      const hostExit = once(fake, 'exit')
      const guard = spawn(exe, [String(fake.pid), dir], {
        cwd: dir,
        detached: true,
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'ignore'],
        env: { ...process.env, ZTOOLS_RECOVERED: recovered ? '1' : '0' }
      })
      const guardExit = once(guard, 'exit', { signal: AbortSignal.timeout(16000) })
      for (let i = 0; i < 150 && !fs.existsSync(journal); i++) await sleep(40)
      guard.stdin.end(mode === 'accepted-quit' ? Buffer.from([1]) : undefined)
      fs.writeFileSync(path.join(dir, 'go'), '')
      assert.equal((await hostExit)[0], code)
      assert.equal((await guardExit)[0], 0, mode)
      const events = fs
        .readFileSync(journal, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((x) => JSON.parse(x))
      assert.deepEqual(
        events.map((x) => x.phase),
        expected,
        mode
      )
      if (mode === 'crash') {
        for (let i = 0; i < 100 && !fs.existsSync(restart); i++) await sleep(40)
        assert.equal(fs.readFileSync(restart, 'utf8'), '1')
        assert.equal(events[1].exitCode, code)
      } else assert.equal(fs.existsSync(restart), false, mode)
      console.log('Guard OK', mode)
    }
  } finally {
    // Only this run's unique fixture directory can be removed.
    assert.equal(path.dirname(dir), os.tmpdir())
    assert.ok(path.basename(dir).startsWith('guard-fixture-'))
    fs.rmSync(dir, { force: true, recursive: true, maxRetries: 10, retryDelay: 150 })
  }
}
if (process.platform === 'win32')
  checkGuard().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
