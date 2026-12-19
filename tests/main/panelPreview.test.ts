import { describe, it, expect, vi } from 'vitest'
import { iconAnalysis } from '../../src/renderer/src/composables/iconAnalysis'
import { normalizePanelFolders, panelPage } from '../../src/shared/superPanelFolders'
import { previewFile } from '../../src/main/core/fileSearch/previewFile'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
describe('panel and preview isolation', () => {
  it('shares renderer requests, evicts errors and respects capacity', async () => {
    const f = vi.fn(async (v: string) => v)
    const read = iconAnalysis(f, 2)
    await Promise.all([read('same'), read('same')])
    expect(f).toHaveBeenCalledTimes(1)
    await read('b')
    await read('c')
    await read('same')
    expect(f).toHaveBeenCalledTimes(4)
    f.mockRejectedValueOnce(new Error('transient'))
    await expect(read('retry')).rejects.toThrow()
    expect(await read('retry')).toBe('retry')
  })
  it('retains the containing page after dissolution and handles legacy commands', () => {
    expect(panelPage({})).toBe(0)
    expect(panelPage({ panelPage: 8 })).toBe(0)
    const source = { name: 'a', panelPage: 4 }
    expect(normalizePanelFolders([{ isFolder: true, items: [source] }])).toEqual([{ name: 'a' }])
    expect(source.panelPage).toBe(4)

    expect(
      normalizePanelFolders([
        { isFolder: true, panelPage: 2, items: [{ name: 'a', panelPage: 1 }] }
      ])
    ).toEqual([{ name: 'a', panelPage: 2 }])
  })
  it('reads only bounded inert content from test profiles', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zt-preview-'))
    try {
      const file = join(dir, '中文 test.html')
      await writeFile(file, '<script>123</script>' + 'a'.repeat(80000))
      expect((await previewFile(file, 0, dir)).text).toMatch(/^<script>123<\/script>.*\n…/)
      expect((await previewFile(file, 0, join(dir, 'no'))).error).toBeTruthy()
      expect((await previewFile(join(dir, 'x.exe'), 0, dir)).error).toBeTruthy()
      const image = join(dir, 'image.png')
      await writeFile(image, Buffer.from('iVBORw0KGgo=', 'base64'))
      expect((await previewFile(image, 0, dir)).image).toMatch(/^data:image\/png/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
