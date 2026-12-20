import { describe, expect, it } from 'vitest'
import {
  actionId,
  matchingActions,
  moveAction,
  parseLayout,
  ranked,
  selectionScope
} from '../../src/shared/selectionLayout'
const share = { name: '共享文件', pluginName: 'fileshare', featureCode: 'share', path: 'plugin' }
const file = { path: 'example.txt', isDirectory: false }
const dir = { path: 'folder', isDirectory: true }
describe('selection action preferences', () => {
  it('requires real file selections, treats mixed groups as files', () => {
    expect(selectionScope({ type: 'file', files: [dir] })).toBe('folder')
    expect(selectionScope({ type: 'file', files: [file, dir] })).toBe('file')
    expect(selectionScope({ type: 'file', files: [] })).toBeNull()
    expect(selectionScope({ type: 'file', files: [{ ...file, path: ' ' }] })).toBeNull()
    expect(selectionScope({ type: 'text', text: 'example.txt' })).toBe('text')
    expect(selectionScope({ type: 'image' })).toBe('image')
  })
  it('only offers enabled file sharing from matching plugin commands', () => {
    for (const kind of [null, 'text', 'image'] as const)
      expect(matchingActions([share], kind)).toEqual([])
    for (const kind of ['file', 'folder'] as const) {
      expect(matchingActions([share], kind)).toEqual([{ ...share, name: '文件共享' }])
      expect(matchingActions([{ ...share, featureCode: 'other' }], kind)).toEqual([])
      expect(matchingActions([], kind)).toEqual([])
    }
    expect(actionId({ ...share, name: 'sensitive text', path: 'private' })).toBe(actionId(share))
  })
  it('retains hidden, missing and new commands on reorder', () => {
    const order = moveAction(['a', 'b'], 'b', 'a', ['a', 'c', 'b'])
    expect(order).toEqual(['b', 'c', 'a'])
    expect(
      ranked(
        ['other', 'a', 'b'].map((id) => ({ id })),
        order
      ).map((r) => r.id)
    ).toEqual(['b', 'a', 'other'])
    expect(moveAction(['a', 'b'], 'ai', 'b', order)).toEqual(order)
    expect(parseLayout(JSON.stringify({ order, hidden: ['b'] }))).toEqual({ order, hidden: ['b'] })
    for (const bad of ['{', 'null', '{"order":[1],"hidden":[]}'])
      expect(parseLayout(bad)).toEqual({ order: [], hidden: [] })
  })
})
