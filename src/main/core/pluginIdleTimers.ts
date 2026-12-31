// Each scheduled callback retains the plugin view until it runs or is cancelled.
export class PluginIdleTimers {
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  cancel(path: string): void {
    clearTimeout(this.timers.get(path))
    this.timers.delete(path)
  }
  schedule(path: string, delayMs: number, check: () => void): void {
    this.cancel(path)
    const timer = setTimeout(() => {
      if (this.timers.get(path) !== timer) return
      this.timers.delete(path)
      check()
    }, delayMs)
    this.timers.set(path, timer)
  }
  clear(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }
}
