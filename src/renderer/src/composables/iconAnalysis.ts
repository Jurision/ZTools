/**
 * Share in-flight jobs across mounted tiles and bound memory for inline icons.
 * @param analyze Renderer-to-host analysis call.
 * @param limit Capacity in icons.
 * @returns Memoized image analysis with transient failure eviction.
 */
export function iconAnalysis<T>(analyze: (src: string) => Promise<T>, limit = 128) {
  const entries = new Map<string, { job: Promise<T>; expires: number }>()
  return (src: string): Promise<T> => {
    const hit = entries.get(src)
    if (hit && hit.expires > Date.now()) return hit.job
    const job = analyze(src)
    // Skip bulky data URLs; mutable local paths expire quickly.
    if (src.length < 49152) {
      entries.set(src, { job, expires: Date.now() + (src.startsWith('data:') ? 300000 : 15000) })
      if (entries.size > limit) entries.delete(entries.keys().next().value!)
      void job.catch(() => {
        if (entries.get(src)?.job === job) entries.delete(src)
      })
    }
    return job
  }
}
export const inspectIcon = iconAnalysis((src: string) => window.ztools.analyzeImage(src))
