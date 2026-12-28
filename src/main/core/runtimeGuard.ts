import { spawn } from 'node:child_process'
import path from 'node:path'

/**
 * Start a Windows process-handle observer only for a ready, packaged launcher.
 * @param directory Application diagnostic directory.
 * @param failed Report observer errors without logging environment, arguments or paths.
 * @returns One-shot disarm callback for an accepted exit or Windows session end.
 */
export function startRuntimeGuard(directory: string, failed: () => void): () => void {
  const exe = path.join(
    process.resourcesPath,
    'app.asar.unpacked',
    'out',
    'main',
    'RuntimeGuard.exe'
  )
  let stopped = false
  let retries = 0
  let retry: NodeJS.Timeout | undefined
  let current: ReturnType<typeof launch> | undefined

  /**
   * Keep the stop pipe private to one observer. It must survive a host crash.
   * @returns Detached Windows child with only stdin connected.
   * @throws If Windows cannot create the child.
   */
  function launch(): import('node:child_process').ChildProcessByStdio<
    import('node:stream').Writable,
    null,
    null
  > {
    return spawn(exe, [String(process.pid), directory], {
      windowsHide: true,
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore']
    })
  }

  /**
   * Replace an unexpectedly lost observer without creating a restart loop.
   * @returns Nothing. Shutdown cancels any pending retry.
   */
  function monitor(): void {
    if (stopped) return
    const started = Date.now()
    let handled = false
    /**
     * Coalesce spawn errors and exits. A pipe error alone cannot prove the child exited.
     * @returns Nothing. Only the current observer may schedule another launch.
     */
    function lost(): void {
      if (handled || stopped) return
      handled = true
      current = undefined
      failed()
      if (Date.now() - started >= 600_000) retries = 0
      if (retries < 3) retry = setTimeout(monitor, 1000 * 2 ** retries++).unref()
    }
    try {
      const guard = launch()
      current = guard
      guard.on('error', () => {
        if (!guard.pid) lost()
        else if (!stopped) failed()
      })
      guard.stdin.on('error', () => {
        if (!stopped) failed()
      })
      guard.once('exit', lost)
      guard.unref()
    } catch {
      lost()
    }
  }
  monitor()
  return () => {
    if (stopped) return
    stopped = true
    clearTimeout(retry)
    current?.stdin.end(Buffer.from([1]))
  }
}
