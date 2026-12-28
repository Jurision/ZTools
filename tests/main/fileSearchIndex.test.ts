import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { FileSearchEngine } from '../../src/main/core/fileSearch/fileSearchEngine'
import { loadEverythingEndpoint } from '../../src/main/core/fileSearch/everythingClient'
import {
  startFakeEverything,
  type FakeEverything,
  type FakeEverythingItem
} from '../helpers/fakeEverything'
let directory: string, fake: FakeEverything, engine: FileSearchEngine
let items: FakeEverythingItem[]
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-index-delta-'))
  items = [{ path: 'E:\\资料\\朱元欣旧稿.txt', modified: Date.now() - 86400000 }]
  fake = await startFakeEverything(items, directory)
  vi.stubEnv('ZTOOLS_EVERYTHING_INI', fake.iniPath)
  engine = new FileSearchEngine()
})
afterEach(async () => {
  engine.dispose()
  await fake.close()
  vi.unstubAllEnvs()
  if (directory.startsWith(path.join(os.tmpdir(), 'ztools-index-delta-')))
    await fs.rm(directory, { recursive: true, force: true })
})

describe('worker engine index refresh lifecycle', () => {
  it('keeps literal matches when the auxiliary Chinese index cannot load', async () => {
    const refresh = vi
      .spyOn(engine, 'refreshIndex')
      .mockRejectedValue(new Error('Chinese index response truncated'))
    const result = await engine.search({ query: '朱元欣', mode: 'fuzzy' })
    expect(result.status).toBe('ok')
    expect(result.items[0]?.name).toBe('朱元欣旧稿.txt')
    refresh.mockRestore()
  })
  it('refreshes on demand after 60s and replaces a 45-minute-old snapshot', async () => {
    const endpoint = (await loadEverythingEndpoint())!
    const now = Date.now() - 60_000
    await engine.refreshIndex(endpoint, true, now)
    items.push({ path: 'E:\\资料\\朱元欣新建.txt', created: now + 30000, modified: now - 86400000 })
    items.push({ path: 'E:\\资料\\朱元欣修改.txt', modified: now + 40000 })
    await engine.refreshIndex(endpoint, false, now + 59000)
    expect(fake.searches.filter((query) => query === 'regex:[㐀-鿿]')).toHaveLength(1)
    expect(fake.searches.some((query) => query.includes('dm:'))).toBe(false)
    await engine.refreshIndex(endpoint, false, now + 60000)
    expect(fake.searches.at(-1)).toMatch(/^<dm:.*\.\.\|dc:.*\.\.>$/)
    const response = await engine.search({ query: 'zyx', mode: 'fuzzy' })
    expect(response.items).toHaveLength(3)
    items.splice(0, 1)
    await engine.refreshIndex(endpoint, false, now + 45 * 60000)
    expect(fake.searches.filter((query) => query === 'regex:[㐀-鿿]')).toHaveLength(2)
    expect((await engine.search({ query: 'zyx', mode: 'fuzzy' })).items).toHaveLength(2)
  })
  it('uses only indexed modification dates when creation-date indexing is disabled', async () => {
    const endpoint = { ...(await loadEverythingEndpoint())!, dateCreatedIndexed: false }
    const now = Date.now() - 60_000
    await engine.refreshIndex(endpoint, true, now)
    items.push({ path: 'E:\\资料\\朱元欣新文件.txt', modified: now + 30000 })
    await engine.refreshIndex(endpoint, false, now + 60000)
    expect(fake.searches.at(-1)).toMatch(/^dm:/)
    expect(fake.searches.at(-1)).not.toContain('dc:')
    expect((await engine.search({ query: 'zyx', mode: 'fuzzy' })).items).toHaveLength(2)
  })

  it('reconciles moved and deleted children with old timestamps via a single changed-parent batch', async () => {
    const endpoint = { ...(await loadEverythingEndpoint())!, dateCreatedIndexed: false }
    const now = Date.now() - 60000
    await engine.refreshIndex(endpoint, true, now)
    items.splice(
      0,
      1,
      { path: 'E:\\资料', folder: true, modified: now + 20000 },
      { path: 'E:\\资料\\朱元欣新名字.txt', modified: 1 }
    )
    await engine.refreshIndex(endpoint, false, now + 60000)
    expect(fake.searches.filter((s) => s.includes('parent:'))).toHaveLength(1)
    expect((await engine.search({ query: 'zyx', mode: 'fuzzy' })).items.map((i) => i.name)).toEqual(
      ['朱元欣新名字.txt']
    )
  })

  it('recovers old timestamps past a full parent page without polling the disk', async () => {
    const endpoint = { ...(await loadEverythingEndpoint())!, dateCreatedIndexed: false }
    const now = Date.now() - 60000
    await engine.refreshIndex(endpoint, true, now)
    items.push({ path: 'E:\\batch', folder: true, modified: now + 20000 })
    for (let i = 0; i < 4100; i++) items.push({ path: 'E:\\batch\\存档' + i + '.txt', modified: 1 })
    items.push({ path: 'E:\\batch\\朱元欣末页.txt', modified: 1 })
    await engine.refreshIndex(endpoint, false, now + 60000)
    expect(fake.searches.filter((s) => s.includes('parent:'))).toHaveLength(2)
    expect(
      (await engine.search({ query: 'zyx', mode: 'fuzzy' })).items.map((i) => i.name)
    ).toContain('朱元欣末页.txt')
  })

  it('handles the entire 131072-row budget without overflowing the stack or rebuilding unchanged names', async () => {
    const endpoint = { ...(await loadEverythingEndpoint())!, dateCreatedIndexed: false }
    const now = Date.now() - 120000
    await engine.refreshIndex(endpoint, true, now)
    items.push({ path: 'E:\\batch', folder: true, modified: now + 1000 })
    for (let i = 0; i < 131071; i++)
      items.push({ path: 'E:\\batch\\存档' + i + '.txt', modified: 1 })
    items.push({ path: 'E:\\batch\\朱元欣末页.txt', modified: 1 })
    await engine.refreshIndex(endpoint, false, now + 60000)
    const key = 'e:\\batch\\朱元欣末页.txt'
    const previous = engine['nameIndex'].get(key)?.prepared
    expect(previous).toBeDefined()
    await engine.refreshIndex(endpoint, false, now + 120000)
    expect(engine['nameIndex'].get(key)?.prepared).toBe(previous)
    expect(fake.searches.filter((s) => s.startsWith('regex:'))).toHaveLength(1)
  }, 30000)
  it('checks old files beyond the first 32 changed directories', async () => {
    const endpoint = { ...(await loadEverythingEndpoint())!, dateCreatedIndexed: false }
    const now = Date.now() - 60000
    await engine.refreshIndex(endpoint, true, now)
    for (let i = 0; i < 39; i++)
      items.push({ path: 'E:\\set' + i, folder: true, modified: now + 20000 })
    items.push({ path: 'E:\\set38\\朱元欣末尾.txt', modified: 1 })
    await engine.refreshIndex(endpoint, false, now + 60000)
    expect(fake.searches.filter((s) => s.includes('parent:'))).toHaveLength(2)
    expect(
      (await engine.search({ query: 'zyx', mode: 'fuzzy' })).items.map((i) => i.name)
    ).toContain('朱元欣末尾.txt')
  })
  it('rechecks visible pinyin matches after deletion without folder metadata and throttles verification', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    try {
      const query = { query: 'zyx', mode: 'fuzzy' }
      expect((await engine.search(query)).items).toHaveLength(1)
      items.length = 0
      clock.mockReturnValue(Date.now() + 61000)
      expect((await engine.search(query)).items).toHaveLength(0)
      await engine.search(query)
      expect(fake.searches.filter((q) => q.startsWith('filelist:'))).toHaveLength(1)
    } finally {
      clock.mockRestore()
    }
  })
  it('does not erase a successful index when refresh loses authentication', async () => {
    const endpoint = (await loadEverythingEndpoint())!
    const now = Date.now() - 60_000
    await engine.refreshIndex(endpoint, true, now)
    await expect(
      engine.refreshIndex({ ...endpoint, password: 'wrong' }, true, now + 60000)
    ).rejects.toThrow('401')
    expect((await engine.search({ query: 'zyx', mode: 'fuzzy' })).items[0]?.name).toBe(
      '朱元欣旧稿.txt'
    )
  })

  it('does no periodic work across idle minutes and catches up before returning the first fuzzy answer', async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const interval = vi.spyOn(globalThis, 'setInterval')
    try {
      await engine.search({ query: 'zyx', mode: 'fuzzy' })
      expect(interval).not.toHaveBeenCalled()
      items.push({ path: 'E:\\资料\\朱元欣新稿.txt', modified: now + 50000 })
      clock.mockReturnValue(now + 600000)
      const literal = await engine.search({ query: '新稿', mode: 'fuzzy', phase: 'literal' })
      expect(literal.items[0]?.name).toBe('朱元欣新稿.txt')
      expect(fake.searches.some((q) => q.includes('dm:'))).toBe(false)
      const result = await engine.search({ query: 'zhuyuanxin', mode: 'fuzzy' })
      expect(result.items).toHaveLength(2)
      expect(fake.searches.filter((q) => q.includes('dm:'))).toHaveLength(1)
      clock.mockReturnValue(now + 3600000)
      await engine.search({ query: '新稿', mode: 'exact' })
      expect(fake.searches.filter((q) => q.startsWith('regex:[㐀'))).toHaveLength(1)
      await engine.search({ query: 'zyx', mode: 'fuzzy' })
      expect(fake.searches.filter((q) => q.startsWith('regex:[㐀'))).toHaveLength(2)
    } finally {
      clock.mockRestore()
      interval.mockRestore()
    }
  })
  it('reuses short-lived raw candidates and then sees a new file', async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const input = { query: '旧稿', phase: 'literal', mode: 'fuzzy' }
      await engine.search(input)
      const first = fake.searches.length
      expect(first).toBeGreaterThan(1)
      await engine.search(input)
      expect(fake.searches).toHaveLength(first)
      items.push({ path: 'E:\\资料\\旧稿备份.txt' })
      clock.mockReturnValue(now + 751)
      expect((await engine.search(input)).items).toHaveLength(2)
    } finally {
      clock.mockRestore()
    }
  })
  it('requeries on mode, filter, sort or direction changes even within the reuse window', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    try {
      const query = { query: '旧稿', phase: 'literal' }
      await engine.search(query)
      for (const change of [
        { mode: 'exact' },
        { mode: 'fuzzy' },
        { types: ['folder'] },
        { types: [] },
        { sort: 'name' },
        { sort: 'name', direction: 'desc' }
      ]) {
        const before = fake.searches.length
        await engine.search({ ...query, ...change })
        expect(fake.searches.length).toBeGreaterThan(before)
      }
    } finally {
      clock.mockRestore()
    }
  })
  it('does not drop Chinese filenames beyond a large date-only page', async () => {
    const endpoint = (await loadEverythingEndpoint())!
    const now = Date.now() - 60_000
    await engine.refreshIndex(endpoint, true, now)
    for (let i = 0; i < 8193; i++) items.push({ path: 'E:\\temp\\' + i + '.tmp', modified: now })
    items.push({ path: 'E:\\资料\\朱元欣新稿.txt', modified: now })
    await engine.refreshIndex(endpoint, false, now + 60000)
    expect(fake.searches.at(-1)).toMatch(/^<dm:.*> <folder:\|regex:/)
    expect((await engine.search({ query: 'zyx', mode: 'fuzzy' })).items).toHaveLength(2)
  })
  it('reuses an authenticated snapshot, rejects corruption and ignores expired snapshots', async () => {
    const options = { file: path.join(directory, 'names.v1'), key: Buffer.alloc(32, 4) }
    const endpoint = (await loadEverythingEndpoint())!
    const now = Date.now()
    engine = new FileSearchEngine(options)
    await Promise.all([
      engine.refreshIndex(endpoint, false, now),
      engine.refreshIndex(endpoint, false, now)
    ])
    expect(fake.searches).toHaveLength(1)
    const bytes = await fs.readFile(options.file)
    expect(bytes.includes(Buffer.from('朱元欣'))).toBe(false)
    engine.dispose()
    engine = new FileSearchEngine(options)
    expect((await engine.search({ query: 'zyx', mode: 'fuzzy' })).items).toHaveLength(1)
    expect(fake.searches.filter((q) => q === 'regex:[㐀-鿿]')).toHaveLength(1)
    engine.dispose()
    bytes[bytes.length - 1] ^= 1
    await fs.writeFile(options.file, bytes)
    engine = new FileSearchEngine(options)
    await engine.refreshIndex(endpoint, false, now)
    expect(fake.searches.filter((q) => q === 'regex:[㐀-鿿]')).toHaveLength(2)
    engine.dispose()
    engine = new FileSearchEngine(options)
    await engine.refreshIndex(endpoint, false, now + 46 * 60000)
    expect(fake.searches.filter((q) => q === 'regex:[㐀-鿿]')).toHaveLength(3)
  })
})

it('learns old dated Chinese paths from explicit results without another index fetch', async () => {
  const endpoint = (await loadEverythingEndpoint())!
  await engine.refreshIndex(endpoint, true, Date.now())
  items.push({ path: 'E:\\Archive\\蓝莓派送.txt', modified: 1, created: 1 })
  const visible = await engine.search({ query: '蓝莓派送', mode: 'exact' })
  expect(visible.items).toHaveLength(1)
  expect(
    (await engine.search({ query: 'lmps', mode: 'fuzzy' })).items.map((x) => x.name)
  ).toContain('蓝莓派送.txt')
  expect(fake.searches.filter((s) => s === 'regex:[㐀-鿿]')).toHaveLength(1)
})
