import { expect, it } from 'vitest'
import { filterSuperPanelPinnedCommands } from '../../src/main/core/superPanelPinnedCommands'

it('unpins only the requested member and preserves empty or single-member groups on repeated removal', () => {
  const removed = { type: 'plugin', path: '/plugin', featureCode: 'first' }
  const retained = { ...removed, featureCode: 'second' }
  const group = { id: 'group', name: 'Tools', isFolder: true, items: [removed, retained] }
  const single = { id: 'single', name: 'Saved', isFolder: true, items: [removed] }
  const result = filterSuperPanelPinnedCommands([group, single], removed)
  expect(result).toEqual({
    changed: true,
    items: [
      { ...group, items: [retained] },
      { ...single, items: [] }
    ]
  })
  expect(filterSuperPanelPinnedCommands(result.items, removed)).toEqual({
    changed: false,
    items: result.items
  })
})
