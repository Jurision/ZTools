import { parentPort, workerData } from 'node:worker_threads'
import { startFakeEverything } from './fakeEverything'
const items = Array.from({ length: 46000 }, (_, index) => ({
  path: `E:\\Synthetic\\资料${String((index * 7919) % 46000).padStart(5, '0')}朱元欣.txt`,
  modified: Date.now() - 86400000 + index
}))
/**
 * Start the large fake index off the measured main thread so fixture serialization does not pollute it.
 * @returns Resolves after publishing only the endpoint path.
 */
async function start(): Promise<void> {
  const fake = await startFakeEverything(items, workerData.directory)
  parentPort!.postMessage({ iniPath: fake.iniPath, count: items.length })
  parentPort!.on('message', (action) => {
    if (action === 'add') items.push({ path: 'E:\\Synthetic\\新增文件.txt', modified: Date.now() })
    parentPort!.postMessage(fake.searches.splice(0))
  })
}
void start()
