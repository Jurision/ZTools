import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, vi } from 'vitest'
import { PluginIdleTimers } from '../../src/main/core/pluginIdleTimers'
import { panelLaunchPath } from '../../src/main/core/panelLaunchPath'
const old = 'D:/Example/v1/Example.exe'
const next = 'D:/Example/v2/Example.exe'
const owner = { path: next, previousLaunchPaths: [old] }
const probe = async (file: string) => (file === old ? ('missing' as const) : ('present' as const))
it('uses only unique explicit migrations and preserves a live original', async () => {
  expect(await panelLaunchPath(old, () => [owner], probe)).toBe(next)
  expect(
    await panelLaunchPath(
      old,
      () => [owner],
      async () => 'present'
    )
  ).toBe(old)
  expect(
    await panelLaunchPath(
      old,
      () => [owner],
      async () => 'unknown'
    )
  ).toBe(old)
  expect(
    await panelLaunchPath(
      old,
      () => [owner],
      async () => 'missing'
    )
  ).toBe(old)
  expect(await panelLaunchPath(old, () => [owner, { ...owner, path: 'D:/Other.exe' }], probe)).toBe(
    old
  )
  expect(await panelLaunchPath(old, () => [{ path: next }], probe)).toBe(old)
  expect(await panelLaunchPath(old, () => [owner, { path: old }], probe)).toBe(old)
  expect(
    await panelLaunchPath(old, () => [{ ...owner, launchVariants: [{ path: old }] }], probe)
  ).toBe(old)
  expect(
    await panelLaunchPath(
      old,
      () => {
        throw Error('closing')
      },
      probe
    )
  ).toBe(old)
})
it('repairs a private shortcut with a missing binary but never changes custom arguments', async () => {
  const link = 'D:/application-launchers/' + 'a'.repeat(64) + '.lnk'
  const read = () => [{ path: next, previousLaunchPaths: [link] }]
  expect(await panelLaunchPath(link, read, probe, () => ({ target: old }))).toBe(next)
  expect(await panelLaunchPath(link, read, probe, () => ({ target: old, args: '--profile' }))).toBe(
    link
  )
  expect(await panelLaunchPath(link, read, probe, () => ({ target: next }))).toBe(link)
})
it('cancels replaced, reopened and terminated plugin timers without retaining views', () => {
  vi.useFakeTimers()
  try {
    const timers = new PluginIdleTimers()
    const close = vi.fn()
    for (let i = 0; i < 500; i++) {
      timers.schedule('a', 300000, close)
      timers.cancel('a')
    }
    expect(vi.getTimerCount()).toBe(0)
    timers.schedule('a', 30000, close)
    timers.schedule('a', 60000, close)
    timers.schedule('b', 300000, close)
    vi.advanceTimersByTime(30000)
    expect(close).not.toHaveBeenCalled()
    vi.advanceTimersByTime(30000)
    expect(close).toHaveBeenCalledOnce()
    timers.clear()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it.runIf(process.platform === 'win32')(
  'checks migration against real isolated files without executing them',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'panel-routes-'))
    try {
      const before = join(dir, 'old.exe'),
        after = join(dir, 'new.exe')
      const read = () => [{ path: after, previousLaunchPaths: [before] }]
      expect(await panelLaunchPath(before, read)).toBe(before)
      await writeFile(after, 'fixture only')
      expect(await panelLaunchPath(before, read)).toBe(after)
      await writeFile(before, 'restored fixture')
      expect(await panelLaunchPath(before, read)).toBe(before)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
)
