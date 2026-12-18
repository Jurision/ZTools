import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { privateLog } from '../../src/main/core/logPrivacy'
import { SearchWorkerClient } from '../../src/main/core/commands/workerClient'
import { readPanelSelection } from '../../src/main/core/panelSelection'

const launch = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFile: launch }))
describe('private context and recovery', () => {
  it('drops clipboard fields, plugin payloads, credentials and getters without changing source', () => {
    const entry = {
      nested: { payload: 'private selection', apiKey: 'private key' },
      get text() {
        throw Error('getter')
      }
    }
    const safe = JSON.stringify(privateLog([entry, 'Bearer private', 'token=private', 'healthy']))
    expect(safe).toContain('healthy')
    expect(safe).not.toContain('private')
    expect(entry.nested.payload).toBe('private selection')
    expect(privateLog(['[Clipboard] read:', 'private'])).toEqual(['[Clipboard] read'])
  })
  it('uses only the isolated reader and refuses invalid targets and partial results', async () => {
    expect(await readPanelSelection(0, 'dir')).toBeNull()
    expect(launch).not.toHaveBeenCalled()
    for (const sample of [
      { type: 'text', text: 'sample' },
      { type: 'file', files: [{ name: 'f', path: 'D:/f', isDirectory: false }] }
    ]) {
      launch.mockImplementationOnce((_, args, opts, callback) => {
        expect(_).toMatch(/app\.asar\.unpacked[\\/]out[\\/]main[\\/]PanelSelection\.exe$/)
        expect(args).toEqual(['45'])
        expect(opts.windowsHide).toBe(true)
        callback(null, JSON.stringify(sample))
      })
      expect(await readPanelSelection(45, 'app.asar/out/main/chunks')).toEqual(sample)
    }
    launch.mockImplementationOnce((_, args, opts, callback) => callback(null, '{'))
    expect(await readPanelSelection(45, 'dir')).toBeNull()
    launch.mockImplementationOnce((_, args, opts, callback) => callback(Error('timeout'), ''))
    expect(await readPanelSelection(45, 'dir')).toBeNull()
  })
  it('republishes a rejected catalog once on the next worker and never after disposal', async () => {
    let count = 0
    const client = new SearchWorkerClient(() => {
      const worker = Object.assign(new EventEmitter(), {
        unref: vi.fn(),
        terminate: vi.fn(),
        postMessage({ id }: any) {
          queueMicrotask(() =>
            worker.emit('message', { id, error: count === 1 ? 'broken' : undefined, value: {} })
          )
        }
      })
      count++
      return worker as any
    })
    await expect(client.publish({} as any)).rejects.toThrow()
    await expect(client.query({} as any, {} as any)).resolves.toEqual({})
    expect(count).toBe(2)
    client.dispose()
    await expect(client.query({} as any, {} as any)).rejects.toThrow()
  })
})
