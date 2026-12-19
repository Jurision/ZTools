import { expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { once } from 'node:events'
import { performance } from 'node:perf_hooks'
import { createRequire } from 'node:module'
import { FileSearchService } from '../../src/main/core/fileSearch/fileSearchService'
import { buildFileSearchTestWorker } from '../helpers/fileSearchWorker'
import { budgetMs, measureHost } from '../helpers/hostLatency'
const require = createRequire(import.meta.url)

/**
 * Request one small response at a time from a fixture.
 * @param worker Isolated server or cache worker.
 * @param action Fixture operation.
 * @returns A bounded response from the worker.
 */
async function request(worker: Worker, action: string) {
  const pending = once(worker, 'message')
  worker.postMessage(action)
  return (await pending)[0]
}

/**
 * Enforce the same active budget in every phase, regardless of idle calibration.
 * @param name Diagnostic label.
 * @param work Measured operation.
 * @returns Original result after checking a complete sample window.
 */
async function check<T>(name: string, work: () => Promise<T>): Promise<T> {
  const { value, stats } = await measureHost(name, work)
  expect(stats.peakActiveMs, JSON.stringify(stats)).toBeLessThan(budgetMs)
  // Keep a separate end-to-end backstop for sorting 46k shuffled hits on a shared runner.
  if (name === 'pinyin-name') expect(stats.elapsedMs).toBeLessThan(3000)
  return value
}

it.each([25, 50])(
  'detects a terminal %i ms stall without waiting for another timer',
  async (ms) => {
    const { stats } = await measureHost('positive-control-' + ms, async () => {
      await new Promise((resolve) => setTimeout(resolve, 35))
      const until = performance.now() + ms
      // Deliberately block this isolated test thread immediately before completion.
      while (performance.now() < until) {
        /* busy */
      }
    })
    expect(stats.peakActiveMs).toBeGreaterThanOrEqual(ms - 1)
    expect(stats.peakActiveMs).toBeGreaterThan(budgetMs)
  }
)

it.each([1, 2, 3])(
  '46k names keep host work below 20 ms during load, typing, sort, restore and refresh (round %i)',
  async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-index-benchmark-'))
    const workers: Worker[] = []
    let service: FileSearchService | undefined
    try {
      const workerPath = await buildFileSearchTestWorker(directory)
      const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild')
      await esbuild.build({
        entryPoints: [
          'tests/helpers/fileSearchBenchmarkServer.ts',
          'tests/helpers/fileSearchCacheProbe.ts'
        ],
        outdir: directory,
        outExtension: { '.js': '.cjs' },
        bundle: true,
        platform: 'node',
        format: 'cjs',
        alias: { '@shared': path.resolve('src/shared') },
        logLevel: 'silent'
      })
      const server = new Worker(path.join(directory, 'fileSearchBenchmarkServer.cjs'), {
        workerData: { directory }
      })
      workers.push(server)
      const [endpoint] = await once(server, 'message')
      expect(endpoint.count).toBe(46000)
      vi.stubEnv('ZTOOLS_EVERYTHING_INI', endpoint.iniPath)
      const host = new FileSearchService({ workerPath })
      service = host
      // Calibrate in this process, not on a separate machine or an earlier run.
      const idle = await measureHost(
        'idle',
        () => new Promise((resolve) => setTimeout(resolve, 160))
      )
      expect(idle.stats.samples).toBeGreaterThan(1)
      expect(idle.stats.elapsedMs - idle.stats.activeMs).toBeGreaterThan(0)
      await check('cold-load', () => host.warmUp())
      const full = 'regex:[㐀-鿿]'
      expect(await request(server, 'queries')).toContain(full)
      const literal = await check('literal', () =>
        host.search({ query: '资料00000', phase: 'literal', limit: 6 })
      )
      expect(literal.items[0]?.name).toBe('资料00000朱元欣.txt')
      for (const sort of ['relevance', 'name'] as const) {
        const response = await check('pinyin-' + sort, () =>
          host.search({ query: 'zyx', mode: 'fuzzy', sort, limit: 50 })
        )
        expect(response.status).toBe('ok')
        expect(response.total).toBe(46000)
        expect(response.items).toHaveLength(50)
        if (sort === 'name') expect(response.items[0].name).toBe('资料00000朱元欣.txt')
      }
      const results = await check('rapid-input', () =>
        Promise.all(
          ['zy', 'zyx', '资料00008'].map((query) =>
            host.search({ query, phase: 'literal', channel: 'typing', limit: 6 })
          )
        )
      )
      expect(results.map((r) => r.status)).toEqual(['cancelled', 'cancelled', 'ok'])
      expect(results[2].items[0]?.name).toBe('资料00008朱元欣.txt')
      expect(await request(server, 'queries')).not.toContain(full)
      await service.dispose()
      service = undefined

      // Separate the encrypted snapshot from the uncached production service exercise.
      const cache = new Worker(path.join(directory, 'fileSearchCacheProbe.cjs'), {
        workerData: { file: path.join(directory, 'cache.bin'), iniPath: endpoint.iniPath }
      })
      workers.push(cache)
      const bytes = await check('snapshot-write', () => request(cache, 'seed'))
      expect(bytes).toBeGreaterThan(0)
      expect(await request(server, 'queries')).toContain(full)
      expect(await check('snapshot-restore', () => request(cache, 'restore'))).toBe(bytes)
      expect(await request(server, 'add')).toEqual([])
      await check('incremental', () => request(cache, 'delta'))
      const delta = await request(server, 'queries')
      expect(delta).toEqual([expect.stringContaining('dm:')])
      expect(await request(cache, 'lookup')).toContain('新增文件.txt')
      expect(await request(cache, 'original')).toBe(46000)
      expect(await request(server, 'queries')).not.toContain(full)
    } finally {
      await service?.dispose()
      await Promise.all(workers.map((worker) => worker.terminate()))
      vi.unstubAllEnvs()
      if (directory.startsWith(path.join(os.tmpdir(), 'ztools-index-benchmark-')))
        await fs.rm(directory, { recursive: true, force: true })
    }
  },
  60000
)
