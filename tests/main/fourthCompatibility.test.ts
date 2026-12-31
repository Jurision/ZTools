import { it, expect, vi } from 'vitest'
import { compareVersions } from '../../internal-plugins/setting/src/utils/pluginUpgrade'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { downloadFile } from '../../src/main/utils/download'
const req = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ net: { request: req }, session: { defaultSession: {} } }))
it.each([
  ['1.2.3-beta.1', '1.2.3', -1],
  ['1.2.3-rc.12', '1.2.3-rc.2', 1],
  ['1.2.3+abc', '1.2.3', 0],
  ['v3.4', '3.4.0', 0],
  ['broken', '3', 0]
])('compares %s to %s', (a, b, d) => expect(compareVersions(a, b)).toBe(d))
it.each(['aborted', 'end'])('rejects partial plugin streams on %s', async (event) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'partial-fixture-'))
  const request = Object.assign(new EventEmitter(), {
    setHeader: vi.fn(),
    end: vi.fn(),
    abort: vi.fn()
  })
  req.mockReturnValue(request)
  try {
    const task = downloadFile('https://example.invalid/fixture', path.join(dir, 'fake.zip'))
    const stream = Object.assign(new EventEmitter(), {
      headers: { 'content-length': '20' },
      statusCode: 200
    })
    request.emit('response', stream)
    stream.emit('data', Buffer.from('abc'))
    stream.emit(event)
    await expect(task).rejects.toThrow(/下载/)
    expect(request.abort).toHaveBeenCalled()
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
