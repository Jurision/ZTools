import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveUpdateChannel } from '../../src/shared/updateChannel'
import {
  fetchLatestServerUpdate,
  resolvePlatformUpdateInfo,
  fetchServerUpdateSources
} from '../../src/main/api/serverUpdateCatalog'

const state = vi.hoisted(() => ({ beta: false, fetch: vi.fn() }))
vi.mock('electron', () => ({ app: { getVersion: () => '3.3.2' }, net: { fetch: state.fetch } }))
vi.mock('../../src/main/api/shared/database', () => ({
  default: { dbGet: () => ({ receiveBetaUpdates: state.beta }) }
}))

/**
 * 生成不联网的 GitHub 发布样本。
 * @param version 定制版版本。
 * @returns 带安装包及更新元数据的模拟发布。
 */
function fixture(version: string) {
  const beta = version.includes('-')
  return {
    tag_name: 'jurision-' + version,
    draft: false,
    prerelease: beta,
    assets: ['ZTools-' + version + '-win-x64-setup.exe', beta ? 'beta.yml' : 'latest.yml'].map(
      (name) => ({
        name,
        state: 'uploaded',
        size: 1024,
        browser_download_url: 'https://example.invalid/file'
      })
    )
  }
}

describe('Jurision Windows feed', () => {
  beforeEach(() => {
    state.beta = false
    state.fetch.mockReset()
  })
  it.runIf(process.platform === 'win32')(
    'selects only complete higher versions and never trusts external URLs',
    async () => {
      state.fetch.mockResolvedValue(
        Response.json([
          fixture('3.3.10'),
          fixture('3.3.9'),
          fixture('3.4.0-beta.1'),
          { ...fixture('9.0.0'), draft: true },
          { ...fixture('8.0.0'), assets: [] },
          { ...fixture('7.0.0'), tag_name: 'v7.0.0' }
        ])
      )
      const result = await fetchLatestServerUpdate()
      expect(state.fetch).toHaveBeenCalledWith(
        'https://api.github.com/repos/Jurision/ZTools/releases?per_page=30',
        expect.objectContaining({ credentials: 'omit', redirect: 'error' })
      )
      expect(result).toMatchObject({ available: true, latestVersion: '3.3.10' })
      expect(await resolvePlatformUpdateInfo(result!)).toMatchObject({
        feedUrl: 'https://github.com/Jurision/ZTools/releases/download/jurision-3.3.10/',
        releaseUrl: 'https://github.com/Jurision/ZTools/releases/tag/jurision-3.3.10',
        downloadUrl:
          'https://github.com/Jurision/ZTools/releases/download/jurision-3.3.10/ZTools-3.3.10-win-x64-setup.exe'
      })
    }
  )
  it.runIf(process.platform === 'win32')(
    'prevents downgrade, duplicate prompts and stable beta prompts',
    async () => {
      for (const v of ['3.3.1', '3.3.2']) {
        state.fetch.mockResolvedValue(Response.json([fixture(v), fixture('3.4.0-beta.1')]))
        expect((await fetchLatestServerUpdate())?.available).toBe(false)
      }
      state.beta = true
      state.fetch.mockResolvedValue(Response.json([fixture('3.4.0-beta.1')]))
      expect((await fetchLatestServerUpdate())?.available).toBe(true)
    }
  )
  it.runIf(process.platform === 'win32')('never falls back to the official API', async () => {
    state.fetch.mockResolvedValue(new Response(null, { status: 403 }))
    await expect(fetchLatestServerUpdate()).rejects.toThrow('403')
    expect(state.fetch).toHaveBeenCalledTimes(1)
  })
  it('rejects path injection', async () => {
    await expect(fetchServerUpdateSources('../bad')).rejects.toThrow()
  })

  it('lets regular releases opt in to beta updates', () => {
    expect(resolveUpdateChannel('3.1.0', true)).toBe('beta')
  })

  it('keeps prerelease builds on the beta channel regardless of preference', () => {
    expect(resolveUpdateChannel('3.1.0-beta.2', false)).toBe('beta')
  })
})
