import { createServer, type Socket } from 'node:net'
import { expect, it } from 'vitest'
import { finishSearchVoice } from '../../src/main/core/searchVoice'

it.runIf(process.platform === 'win32')(
  'waits for close, sends no content and tolerates a missing or stalled helper',
  async () => {
    const pid = process.pid
    const endpoint = '\\\\.\\pipe\\ZTools.SearchVoice.' + pid
    await finishSearchVoice(pid)
    let received = 0
    let remote: Socket | undefined
    const server = createServer((socket) => {
      remote = socket
      socket.on('data', (chunk) => {
        received += chunk.length
      })
    })
    await new Promise<void>((resolve, reject) =>
      server.once('error', reject).listen(endpoint, resolve)
    )
    try {
      let completed = false
      const first = finishSearchVoice(pid, 1500).then(() => {
        completed = true
      })
      await new Promise((resolve) => server.once('connection', resolve))
      expect(completed).toBe(false)
      remote!.end()
      await first
      expect(completed).toBe(true)
      const start = Date.now()
      await finishSearchVoice(pid, 80)
      expect(Date.now() - start).toBeLessThan(1000)
      expect(received).toBe(0)
    } finally {
      remote?.destroy()
      server.close()
    }
  }
)
