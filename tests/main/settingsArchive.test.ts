import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { restoreSettings, selectSettings, seal, unseal } from '../../src/main/core/settingsArchive'
import { inventory } from '../../src/main/core/applicationInventory'
it('keeps only selected layout, discovery and search settings and authenticates the file', async () => {
  const password = randomUUID()
  const input = {
    'settings-general': {
      hotkey: 'Ctrl+Space',
      proxyUrl: 'omit',
      searchSources: { hiddenApplicationPaths: ['x'] }
    },
    'super-panel-wheel-profiles-v1': { 'app.exe': Array(8).fill(null) },
    'portable-discovery-v1': { accepted: ['app'], observed: ['omit'] },
    history: ['omit'],
    providers: ['omit']
  }
  const archive = await seal(input, password)
  expect(archive.includes(Buffer.from('Ctrl+Space'))).toBe(false)
  const decoded = await unseal(archive, password)
  expect(decoded).toEqual(selectSettings(input))
  expect(JSON.stringify(decoded)).not.toContain('omit')
  await expect(unseal(archive, randomUUID())).rejects.toThrow()
  archive[archive.length - 1] ^= 1
  await expect(unseal(archive, password)).rejects.toThrow()
  expect(() => selectSettings({ 'super-panel-pinned': [{}] })).toThrow()
})
it('preserves unrelated preferences and rolls back partial writes', () => {
  const values: Record<string, unknown> = { 'settings-general': { theme: 'light' } }
  const db = {
    dbGet: (key: string) => values[key],
    dbPut: (key: string, value: unknown) => {
      if (key === 'app-shortcuts') return { ok: false }
      values[key] = value
      return { ok: true }
    },
    dbRemove: (key: string) => delete values[key]
  }
  const input = { 'settings-general': { hotkey: 'Ctrl+Space' } }
  expect(() => restoreSettings(db, { ...input, 'app-shortcuts': [] })).toThrow()
  expect(values['settings-general']).toEqual({ theme: 'light' })
  restoreSettings(db, input)
  expect(values['settings-general']).toEqual({ theme: 'light', hotkey: 'Ctrl+Space' })
})
it('flags suspected duplicates and missing targets without collapsing versions or revealing arguments', async () => {
  const rows = await inventory(
    [
      { name: 'Tool', path: 'one', targetPath: 'gone', launchSignature: 'omit' },
      { name: 'TOOL', path: 'two' },
      { name: 'Other', path: 'store' }
    ],
    { hiddenApplicationPaths: ['two'] },
    async (p) => p === 'gone'
  )
  expect(rows.map((x) => [x.broken, x.duplicate, x.hidden])).toEqual([
    [true, true, false],
    [false, true, true],
    [false, false, false]
  ])
  expect(JSON.stringify(rows)).not.toContain('omit')
})
