/**
 * Bound a prerequisite without leaving an unhandled rejection on late failure.
 * @param task Work already underway.
 * @param ms Deadline in milliseconds.
 * @returns The operation result.
 * @throws If the operation fails or times out.
 */
export async function withinWindowDeadline<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Window load timed out')), ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Retry a failed local navigation once, never replay a user navigation.
 * @param load Load the original URL.
 * @param current Whether this window still owns the initial, empty document.
 * @returns True after load or supersession, false for an initial navigation failure.
 */
export async function loadInitialWindow(
  load: () => Promise<void>,
  current: () => boolean
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await withinWindowDeadline(load(), 20000)
      return true
    } catch (error) {
      // A close, redirect or a new page cancels the previous navigation.
      if ((error as { code?: string })?.code === 'ERR_ABORTED') return true
      if (!current()) return false
    }
  }
  return false
}
