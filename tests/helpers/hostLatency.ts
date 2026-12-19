import { performance } from 'node:perf_hooks'
export const budgetMs = 20

/**
 * Measure main-loop work between probes. Raw sampling gaps include time asleep in OS
 * polling, so retain both values and gate only the active part, without baseline subtraction.
 * @param label Phase for diagnostics.
 * @param operation Work under test, including synchronous startup and completion.
 * @returns Result and the largest observed active interval, including the final partial one.
 */
export async function measureHost<T>(label: string, operation: () => Promise<T>) {
  let peakActiveMs = 0
  let maxGapMs = 0
  let samples = 0
  const cpu = process.cpuUsage()
  const start = performance.eventLoopUtilization()
  let previous = start
  /**
   * Account for all time since the preceding check, even when timer delivery is late.
   * @returns No value.
   */
  function sample(): void {
    const current = performance.eventLoopUtilization()
    const active = current.active - previous.active
    const idle = current.idle - previous.idle
    peakActiveMs = Math.max(peakActiveMs, active)
    maxGapMs = Math.max(maxGapMs, active + idle)
    samples++
    previous = current
  }
  const timer = setInterval(sample, 1)
  try {
    const value = await operation()
    // Never depend on another timer firing after the last synchronous callback.
    sample()
    const used = process.cpuUsage(cpu)
    const activeMs = previous.active - start.active
    const elapsedMs = activeMs + previous.idle - start.idle
    const processCpuMs = (used.user + used.system) / 1000
    const stats = { label, elapsedMs, activeMs, peakActiveMs, maxGapMs, samples, processCpuMs }
    console.log(JSON.stringify(stats))
    return { value, stats }
  } finally {
    clearInterval(timer)
  }
}
