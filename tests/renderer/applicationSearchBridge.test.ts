import { expect, it, vi } from 'vitest'
import { effectScope, reactive } from 'vue'
import { normalizeSearchSources } from '../../src/shared/searchSources'
import { useSearchResults } from '../../src/renderer/src/composables/useSearchResults'

const app = { type: 'direct', subType: 'app', name: '重庆天气', path: 'C:/Fixture/Weather.exe' }
const first = { ...app, name: 'Local', path: 'C:/Fixture/Local.exe' }
const store = {
  commands: [app, first],
  history: [],
  isCommandDisabled: vi.fn(() => false),
  search: vi.fn(() => ({ bestMatches: [first], regexMatches: [] }))
}
const prefs = { searchSources: normalizeSearchSources({}) }
vi.mock('../../src/renderer/src/stores/commandDataStore', () => ({
  useCommandDataStore: () => store
}))
vi.mock('../../src/renderer/src/stores/windowStore', () => ({ useWindowStore: () => prefs }))

it('keeps immediate matches and ignores stale, unknown, duplicated or failed worker replies', async () => {
  const pending: Array<(result: unknown) => void> = []
  const client = {
    query: vi.fn(() => new Promise((resolve) => pending.push(resolve))),
    cancel: vi.fn(),
    releaseSearch: vi.fn()
  }
  vi.stubGlobal('window', { ztools: { commands: client, getUsageStats: async () => [] } })
  const scope = effectScope()
  const props = reactive({ searchQuery: 'zhong' })
  try {
    const state = scope.run(() => useSearchResults(props))!
    const output = state.bestSearchResults
    expect(output.value).toEqual([])
    expect(store.search).not.toHaveBeenCalled()
    expect(state.resolvePending()).toBe(true)
    expect(output.value).toEqual([first])
    expect(store.search).toHaveBeenCalledWith('zhong', undefined, true)
    props.searchQuery = 'chong'
    pending[0]({ bestSearchResults: [app] })
    await Promise.resolve()
    expect(output.value).toEqual([])
    pending[1]({ bestSearchResults: [first, app, { ...app, path: 'unknown' }] })
    await vi.waitFor(() => expect(output.value).toEqual([first, app]))
    props.searchQuery = 'other'
    expect(output.value).toEqual([])
    pending[2]({ error: 'unavailable' })
    await vi.waitFor(() => expect(client.releaseSearch).toHaveBeenCalledTimes(3))
    expect(output.value).toEqual([first])
    props.searchQuery = 'weather'
    store.search.mockClear()
    pending[3]({ bestSearchResults: [{ ...app, highlightRanges: [[0, 1]] }] })
    await vi.waitFor(() => expect(output.value[0]?.name).toEqual(app.name))
    expect(store.search).not.toHaveBeenCalled()
    props.searchQuery = '>settings'
    props.searchQuery = ''
    expect(client.query).toHaveBeenCalledTimes(4)
    expect(client.cancel).toHaveBeenCalledTimes(4)
    expect(output.value).toEqual([])
  } finally {
    scope.stop()
    vi.unstubAllGlobals()
  }
})

it('does not inject a late worker result after early Enter', async () => {
  let finish!: (value: unknown) => void
  const client = {
    query: () =>
      new Promise((resolve) => {
        finish = resolve
      }),
    cancel: vi.fn(),
    releaseSearch: vi.fn()
  }
  vi.stubGlobal('window', { ztools: { commands: client, getUsageStats: async () => [] } })
  const scope = effectScope()
  try {
    const result = scope.run(() => useSearchResults(reactive({ searchQuery: 'now' })))!
    expect(result.resolvePending()).toBe(true)
    finish({ bestSearchResults: [app] })
    await vi.waitFor(() => expect(client.releaseSearch).toHaveBeenCalledOnce())
    expect(result.bestSearchResults.value).toEqual([first])
  } finally {
    scope.stop()
    vi.unstubAllGlobals()
  }
})
