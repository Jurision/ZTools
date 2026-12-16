import { createConnection } from 'node:net'

/**
 * Connect to the one-shot pipe opened only for this process's middle-button voice session.
 * No text or app information crosses the pipe. A missing helper fails open immediately.
 * @param pid Launcher process identifier, isolated in tests.
 * @param timeoutMs Upper bound on waiting for the input method to close.
 * @returns Resolves on acknowledgment, timeout or unavailable helper.
 */
export function finishSearchVoice(pid = process.pid, timeoutMs = 480): Promise<void> {
  return new Promise((resolve) => {
    const connection = createConnection('\\\\.\\pipe\\ZTools.SearchVoice.' + pid)
    // The helper closes its end after observing the voice panel disappear.
    const timer = setTimeout(() => connection.destroy(), timeoutMs)
    connection.on('error', () => connection.destroy())
    connection.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
    connection.resume()
  })
}
