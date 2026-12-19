import { expect, it } from 'vitest'
import { rankApplications } from '../../src/renderer/src/composables/homeApplications'
import { undoPanelGroups } from '../../src/shared/superPanelFolders'
it('keeps exact matches first, previous choice above habit, plugins in place', () => {
  const [a, b, c, d, e] = ['new', 'news', 'newer', 'mynew', 'newest'].map((name) => ({
    name,
    path: name,
    type: 'direct',
    subType: 'app'
  }))
  const plugin = { name: 'other', path: 'p', type: 'plugin', subType: '' }
  const history = [d, b, e].map((x, i) => ({
    ...x,
    useCount: i ? 2 : 1000,
    lastUsed: i === 2 ? 1 : Date.now()
  }))
  expect(rankApplications([e, plugin, d, b, c, a], 'NEW', history, c)).toEqual([
    a,
    plugin,
    c,
    b,
    e,
    d
  ])
  expect(rankApplications([e, c, b], 'new', history)).toEqual([b, e, c])
})
it('undo keeps disabled members, restores repeated removals in order and preserves new items', () => {
  const a = { id: 'a', items: ['disabled'] },
    b = { id: 'b', items: [] },
    added = { id: 'c', items: [] }
  const stack = [
    { index: 0, folder: a },
    { index: 0, folder: b }
  ]
  const result = undoPanelGroups([added] as (typeof a)[], stack)
  expect(result).toEqual([a, b, added])
  expect(undoPanelGroups(result, stack)).toEqual(result)
})
