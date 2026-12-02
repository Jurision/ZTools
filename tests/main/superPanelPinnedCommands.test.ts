import { expect, it } from 'vitest'
import { filterSuperPanelPinnedCommands } from '../../src/main/core/superPanelPinnedCommands'

it('unpins only the requested member and releases the remaining command in place on repeated removal', () => {
  const removed = { type: 'plugin', path: '/plugin', featureCode: 'first' }
  const retained = { ...removed, featureCode: 'second' }
  const group = { id: 'group', name: 'Tools', isFolder: true, items: [removed, retained] }
  const single = { id: 'single', name: 'Saved', isFolder: true, items: [removed] }
  const result = filterSuperPanelPinnedCommands([group, single], removed)
  expect(result).toEqual({
    changed: true,
    items: [retained, { ...single, items: [] }]
  })
  expect(filterSuperPanelPinnedCommands(result.items, removed)).toEqual({
    changed: false,
    items: result.items
  })
})

it('normalizes stored singleton chains without touching unrelated groups or hidden members', () => {
  const command = { path: 'fixture:hidden', type: 'plugin' }
  const multiple = { isFolder: true, items: [{ path: 'other' }, command] }
  const input = [multiple, { isFolder: true, items: [{ isFolder: true, items: [command] }] }]
  const result = filterSuperPanelPinnedCommands(input, { path: 'absent' })
  expect(result.items).toEqual([multiple, command])
  expect(result.items[0]).toBe(multiple)
  expect(result.items[1]).toBe(command)
})
