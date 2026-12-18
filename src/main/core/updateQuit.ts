const prefix = '--ztools-update-quit='

/**
 * Only an explicit, single-purpose launch can request a managed update.
 * @param args User arguments after the executable and optional development entry.
 * @returns The request token, or null for ordinary launches.
 */
export function updateToken(args: string[]): string | null {
  return args.length === 1 && args[0].startsWith(prefix) ? args[0].slice(prefix.length) : null
}

/**
 * Reject late requests or requests intended for a different running instance.
 * @param token Target process and creation timestamp.
 * @param pid Current host PID.
 * @param now Current time in milliseconds.
 * @returns Whether this instance can process the request.
 */
export function targetsHost(token: string, pid: number, now: number): boolean {
  const [target, created] = token.split(':')
  const elapsed = now - Number(created)
  return /^\d+:\d{13}$/.test(token) && target === String(pid) && elapsed >= 0 && elapsed <= 10000
}

/**
 * Wait for idle plugins to persist their exit state before taking the tray exit path.
 * @param idle Whether closing is still safe.
 * @param notify Notify cached plugins once.
 * @param quit Perform the normal application quit.
 * @returns Whether shutdown was initiated.
 */
export async function quitIdleHost(
  idle: () => boolean,
  notify: () => void,
  quit: () => void
): Promise<boolean> {
  if (!idle()) return false
  // An idle interval avoids interrupting the tail of a user action.
  await new Promise((resolve) => setTimeout(resolve, 750))
  if (!idle()) return false
  notify()
  // Allow queued renderer IPC and the paper editor's 500 ms debounce to settle.
  await new Promise((resolve) => setTimeout(resolve, 1200))
  if (!idle()) return false
  quit()
  return true
}
