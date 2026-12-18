import { afterEach, expect, it, vi } from 'vitest'
import { quitIdleHost, targetsHost, updateToken } from '../../src/main/core/updateQuit'
afterEach(() => {
  vi.useRealTimers()
})
it('accepts only a single explicit update launch for this host within ten seconds', () => {
  const flag = '--ztools-update-quit=42:1800000000000'
  expect(updateToken([flag])).toBe('42:1800000000000')
  expect(updateToken(['--ztools-send-to-panel', flag])).toBeNull()
  expect(updateToken([])).toBeNull()
  expect(updateToken(['x.zpx'])).toBeNull()
  expect(targetsHost('42:1800000000000', 42, 1800000000001)).toBe(true)
  for (const token of [
    '42:1800000000000x',
    '42:1800000000000:1',
    '43:1800000000000',
    '42:1799999900000',
    '42:1800000000010',
    ''
  ]) {
    expect(targetsHost(token, 42, 1800000000001)).toBe(false)
  }
})
it.each([0, 1, 2, 3])('stops on busy check %i and only quits after notification', async (limit) => {
  vi.useFakeTimers()
  let checks = 0
  const events: string[] = []
  const result = quitIdleHost(
    () => checks++ < limit,
    () => events.push('notify'),
    () => events.push('quit')
  )
  await vi.runAllTimersAsync()
  expect(await result).toBe(limit === 3)
  expect(events).toEqual(limit === 3 ? ['notify', 'quit'] : limit === 2 ? ['notify'] : [])
})
it('does not proceed if plugin notification fails', async () => {
  vi.useFakeTimers()
  const quit = vi.fn()
  const check = expect(
    quitIdleHost(
      () => true,
      () => {
        throw new Error('plugin busy')
      },
      quit
    )
  ).rejects.toThrow('plugin busy')
  await vi.runAllTimersAsync()
  await check
  expect(quit).not.toHaveBeenCalled()
})
