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
  try {
    // Keep the observer independent of console windows. The pipe carries only a stop byte.
    const guard = spawn(exe, [String(process.pid), directory], {
      windowsHide: true,
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore']
    })
    let stopped = false
    guard.on('error', failed)
    guard.stdin.on('error', failed)
    guard.once('exit', () => {
      if (!stopped) failed()
    })
    guard.unref()
    return () => {
      if (stopped) return
      stopped = true
      guard.stdin.end(Buffer.from([1]))
    }
  } catch {
    failed()
    return () => {}
  }
}
