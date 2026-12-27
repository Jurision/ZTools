import { it, expect, vi } from 'vitest'
const stream = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ ipcMain: {} }))
vi.mock('../../src/main/core/detachedWindowManager', () => ({ default: {} }))
vi.mock('../../src/main/core/aiProviderService.js', () => ({ default: {} }))
vi.mock('../../src/main/core/officialAIService.js', () => ({ default: {} }))
vi.mock('../../src/main/api/plugin/aiProtocol/adapters', () => ({
  createAdapter: () => ({ stream })
}))
import api from '../../src/main/api/plugin/ai'
it('retains partial content and reports an interrupted or stalled assistant without automatic resends', async () => {
  vi.useFakeTimers()
  const instance = Object.create(api)
  instance.pluginManager = { getPluginInfoByWebContents: () => ({ name: 'ai-helper' }) }
  instance.getModelConfig = async () => ({ model: { modelId: 'mock' }, provider: {} })
  instance.notifyAiStatus = () => {}
  const output: string[] = []
  const request = { messages: [{ role: 'user', content: 'example' }] }
  const invoke = () =>
    instance.callAIStream(request, 'a', { isDestroyed: () => false }, (m: any) =>
      output.push(m.content)
    )
  try {
    stream.mockImplementationOnce(async (_o, _signal, emit) => {
      emit({ content: 'first' })
      throw new Error('offline')
    })
    await expect(invoke()).rejects.toThrow()
    expect(output.join('')).toContain('first')
    expect(output.join('')).toContain('重新生成')
    stream.mockImplementationOnce(
      (_o, signal) =>
        new Promise((_r, reject) =>
          signal.addEventListener('abort', () => reject(new Error('timeout')))
        )
    )
    const pending = expect(invoke()).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(120001)
    await pending
    expect(output.at(-1)).toContain('超时')
    expect(request.messages).toHaveLength(1)
    expect(stream).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})
