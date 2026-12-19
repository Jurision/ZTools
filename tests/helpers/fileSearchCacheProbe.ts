import { parentPort, workerData } from 'node:worker_threads'
import { FileSearchEngine } from '../../src/main/core/fileSearch/fileSearchEngine'
import { loadEverythingEndpoint } from '../../src/main/core/fileSearch/everythingClient'
import { randomBytes } from 'node:crypto'
import { stat } from 'node:fs/promises'

process.env.ZTOOLS_EVERYTHING_INI = workerData.iniPath
const cache = { file: workerData.file, key: randomBytes(32) }
const started = Date.now() - 61000
let engine = new FileSearchEngine(cache)

/**
 * Exercise real snapshot writes, cold restores and one incremental interval without sleeping.
 * @param action One sequential request from the test host.
 * @returns Completion after reporting the phase to the test.
 */
async function run(action: string): Promise<void> {
  const endpoint = await loadEverythingEndpoint()
  if (!endpoint) throw new Error('Missing fixture endpoint')
  if (action === 'restore') {
    engine.dispose()
    engine = new FileSearchEngine(cache)
  }
  if (action === 'original') {
    const response = await engine.search({ query: 'zyx', mode: 'fuzzy', limit: 5 })
    parentPort!.postMessage(response.total)
    return
  }
  if (action === 'lookup') {
    const response = await engine.search({ query: 'xzwj', mode: 'fuzzy', limit: 5 })
    parentPort!.postMessage(response.items.map((item) => item.name))
    return
  }
  await engine.refreshIndex(endpoint, action === 'seed', started + (action === 'delta' ? 61000 : 0))
  parentPort!.postMessage((await stat(cache.file)).size)
}
parentPort!.on('message', run)
