import { expect, it, vi } from 'vitest'
import { loadInitialWindow, withinWindowDeadline } from '../../src/main/core/windowLoad'
import { assertSafePluginArtifactPart } from '../../src/main/utils/pluginStorage'

it.each(['..', '../outside', 'x/y', 'bad:stream', 'NUL', 'name.', 'name '])(
  'rejects invalid plugin directory %s',
  (name) => {
    expect(() => assertSafePluginArtifactPart(name, 'name')).toThrow()
  }
)
it('keeps legitimate localized plugin names', () => {
  expect(() => assertSafePluginArtifactPart('计算稿纸-1.4', 'name')).not.toThrow()
})
it('retries the initial navigation once and recovers', async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error('temporary')).mockResolvedValue(undefined)
  expect(await loadInitialWindow(load, () => true)).toBe(true)
  expect(load).toHaveBeenCalledTimes(2)
})
it('stops after repeated failure', async () => {
  const load = vi.fn().mockRejectedValue(new Error('failed'))
  expect(await loadInitialWindow(load, () => true)).toBe(false)
  expect(load).toHaveBeenCalledTimes(2)
})
it('does not replay after a close or a redirect', async () => {
  const load = vi.fn().mockRejectedValue(new Error('closed'))
  expect(await loadInitialWindow(load, () => false)).toBe(false)
  expect(load).toHaveBeenCalledOnce()
})
it('bounds stalled setup and consumes late rejections', async () => {
  vi.useFakeTimers()
  try {
    let reject!: (reason: Error) => void
    const stalled = new Promise<void>((_, fail) => {
      reject = fail
    })
    const done = expect(withinWindowDeadline(stalled, 200)).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(200)
    await done
    reject(new Error('late'))
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
