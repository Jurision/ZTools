import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { startRuntimeGuard } from '../../src/main/core/runtimeGuard'

type Observer = EventEmitter & {
  stdin: EventEmitter & { end: ReturnType<typeof vi.fn> }
  unref: () => void
  pid: number
}

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn }))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  spawn.mockReset()
})

/**
 * Model Windows exit and stdin signals without touching the running application.
 * @returns Recorded observers with a mock stop pipe.
 */
function setup(): Observer[] {
  vi.useFakeTimers()
  vi.stubGlobal('process', Object.assign(Object.create(process), { resourcesPath: 'fixture' }))
  const children: Observer[] = []
  /**
   * Simulate a successfully started process.
   * @returns Isolated event emitter and stop pipe.
   */
  function child(): Observer {
    return Object.assign(new EventEmitter(), {
      stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
      unref: vi.fn(),
      pid: 42
    })
  }
  spawn.mockImplementation(() => {
    const instance = child()
    children.push(instance)
    return instance
  })
  return children
}

it('replaces only a dead observer, disarms its successor and cancels pending retries', () => {
  const children = setup()
  const stop = startRuntimeGuard('fixture', vi.fn())
  children[0].stdin.emit('error', new Error())
  vi.advanceTimersByTime(2000)
  expect(children).toHaveLength(1)
  children[0].emit('exit', 2)
  vi.advanceTimersByTime(1000)
  expect(children).toHaveLength(2)
  stop()
  stop()
  expect(children[1].stdin.end).toHaveBeenCalledExactlyOnceWith(Buffer.from([1]))
  children[1].emit('exit', 0)
  vi.runAllTimers()
  expect(children).toHaveLength(2)
})

it('bounds failed launches and never retries after normal shutdown', () => {
  const children = setup()
  spawn.mockImplementation(() => {
    throw new Error()
  })
  const stop = startRuntimeGuard('fixture', vi.fn())
  vi.advanceTimersByTime(60000)
  expect(spawn).toHaveBeenCalledTimes(4)
  stop()
  expect(children).toHaveLength(0)
  spawn.mockClear()
  startRuntimeGuard('fixture', vi.fn())()
  vi.runAllTimers()
  expect(spawn).toHaveBeenCalledTimes(1)
})
