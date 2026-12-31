import fs from 'node:fs/promises'
import { resolvePanelIcons } from '../../src/main/core/superPanelIcons'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  theme: { shouldUseDarkColors: false },
  handle: vi.fn(),
  getFileIcon: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => tempDirectories[0] },
  nativeTheme: mocks.theme,
  protocol: {}
}))

vi.mock('../../src/main/core/native/index', () => ({
  IconExtractor: {
    getFileIcon: mocks.getFileIcon
  }
}))

import { registerIconProtocolForSession } from '../../src/main/core/iconProtocol'

const tempDirectories: string[] = []

afterEach(async () => {
  mocks.theme.shouldUseDarkColors = false
  mocks.handle.mockReset()
  mocks.getFileIcon.mockReset()
  await Promise.all(
    tempDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))
  )
})

describe('icon protocol', () => {
  it('直接返回 UWP PNG 原图，不提取 PNG 文件类型图标', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-icon-protocol-'))
    tempDirectories.push(directory)
    const iconPath = path.join(directory, 'uwp-icon.png')
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    await fs.writeFile(iconPath, png)

    const session = {
      protocol: {
        isProtocolHandled: vi.fn(() => false),
        handle: mocks.handle
      }
    }
    registerIconProtocolForSession(session as never)
    const handler = mocks.handle.mock.calls[0]?.[1] as (request: {
      url: string
    }) => Promise<Response>

    const response = await handler({ url: `ztools-icon://${encodeURIComponent(iconPath)}` })

    expect(Buffer.from(await response.arrayBuffer())).toEqual(png)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(mocks.getFileIcon).not.toHaveBeenCalled()
  })
})
it('refreshes direct, previous and grouped paths but never guesses from names or overrides custom icons', () => {
  const app = {
    name: 'Same',
    path: 'C:/New/app.exe',
    icon: 'new',
    previousLaunchPaths: ['C:/Old/app.exe'],
    sourcePaths: ['shared']
  }
  const base = { name: 'Same', type: 'direct', path: 'C:/Old/app.exe', icon: 'old' }
  const custom = { ...base, panelIcon: 'manual' }
  const group = {
    name: 'G',
    isFolder: true,
    items: [base, custom, { ...base, path: 'shared' }, { ...base, type: 'plugin' }]
  }
  const result = resolvePanelIcons(
    [{ ...base, path: app.path }, group],
    [app, { ...app, path: 'other', previousLaunchPaths: [] }],
    os.tmpdir()
  )
  expect(result[0].icon).toBe('new')
  expect(result[1].items).toEqual([
    { ...base, icon: 'new' },
    custom,
    { ...base, path: 'shared' },
    { ...base, type: 'plugin' }
  ])
  expect(base.icon).toBe('old')
})

it('recovers the last good app image when package assets disappear and retries after repair', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'panel-icon-'))
  tempDirectories.push(dir)
  const pin = { name: 'App', path: 'uwp:App!Main', type: 'direct', icon: 'obsolete' }
  const file = path.join(dir, 'v1.png')
  const next = path.join(dir, 'v2.png')
  const png = Buffer.from('89504e470d0a1a0a01', 'hex')
  await fs.writeFile(file, png)
  registerIconProtocolForSession({
    protocol: { isProtocolHandled: () => false, handle: mocks.handle }
  } as never)
  const handler = mocks.handle.mock.calls[0][1]
  for (const source of [file, next, next]) {
    const url = 'ztools-icon://' + encodeURIComponent(source)
    const display = resolvePanelIcons([pin], [{ ...pin, path: 'UWP:app!main', icon: url }], dir)
    const response = await handler({ url: display[0].icon })
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png)
    if (source === next) {
      png[8] = 2
      await fs.writeFile(next, png)
    }
  }
  expect(mocks.getFileIcon).not.toHaveBeenCalled()
})

it('keeps light and dark package assets separate and falls back to the manifest', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-theme-'))
  tempDirectories.push(dir)
  const root = path.join(dir, 'WindowsApps', 'fixture')
  await fs.mkdir(root, { recursive: true })
  const base = path.join(root, 'Logo.png')
  const light = Buffer.from('89504e470d0a1a0a01', 'hex')
  const original = Buffer.from('89504e470d0a1a0a02', 'hex')
  await fs.writeFile(base, original)
  await fs.writeFile(path.join(root, 'Logo.targetsize-96_altform-lightunplated.png'), light)
  registerIconProtocolForSession({
    protocol: { isProtocolHandled: () => false, handle: mocks.handle }
  } as never)
  const handler = mocks.handle.mock.calls[0][1]
  for (const dark of [false, true, false]) {
    mocks.theme.shouldUseDarkColors = dark
    const response = await handler({ url: 'ztools-icon://' + encodeURIComponent(base) })
    expect(Buffer.from(await response.arrayBuffer())).toEqual(dark ? original : light)
  }
})

it('shares simultaneous requests and invalidates changed executables', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'icon-coalesce-'))
  tempDirectories.push(dir)
  const file = path.join(dir, 'fixture.exe')
  await fs.writeFile(file, 'first')
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1])
  mocks.getFileIcon.mockResolvedValue(png)
  const mod = await import('../../src/main/core/iconProtocol')
  await Promise.all(Array.from({ length: 12 }, () => mod.getFileIconAsBase64(file)))
  expect(mocks.getFileIcon).toHaveBeenCalledTimes(1)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(Date.now() + 31000)
    if (process.platform === 'win32') {
      await mod.getFileIconAsBase64(file)
      expect(mocks.getFileIcon).toHaveBeenCalledTimes(1)
      vi.setSystemTime(Date.now() + 31000)
    }
    await fs.writeFile(file, 'second version')
    await mod.getFileIconAsBase64(file)
    expect(mocks.getFileIcon).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})
