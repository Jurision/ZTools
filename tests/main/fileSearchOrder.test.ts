import { expect, it } from 'vitest'
import {
  sortFileResults,
  type FileSearchItem,
  type FileSearchHistory
} from '../../src/shared/fileSearch'

it('keeps the full sort prefix in every mode, direction and result limit', () => {
  const history: FileSearchHistory = {}
  const rows: FileSearchItem[] = Array.from({ length: 1307 }, (_, i) => {
    const n = (i * 443) % 1307
    const name = '资料' + (n % 125) + ['.txt', '.jpg', '.zip', ''][n % 4]
    const path = 'E:/' + n + '/' + name
    if (i % 7 === 0) history[path.toLowerCase()] = { count: 1 + (i % 4), lastOpened: i }
    return {
      name,
      path,
      dir: 'E:/' + n,
      isFolder: n % 4 === 3,
      size: n % 6,
      modified: n % 7,
      score: [0, 10010, 20020, 30030, 34034, 41041, 52052][n % 7]
    }
  })
  for (const sort of ['name', 'size', 'recent', 'type', 'relevance'] as const) {
    for (const direction of ['asc', 'desc'] as const) {
      const all = sortFileResults(rows, sort, history, direction)
      for (const limit of [0, 1, 6, 50, 100, 500, 700, 1500]) {
        const page = sortFileResults(rows, sort, history, direction, limit)
        expect(page.map((item) => item.path)).toEqual(all.slice(0, limit).map((item) => item.path))
      }
    }
  }
})
it('compares numeric names naturally and preserves insertion order on identical ties', () => {
  const rows = [
    '资料12',
    '资料2',
    '资料1',
    '资料2',
    '资料2',
    '资料3',
    '资料4',
    '资料5',
    '资料6'
  ].map((name, i) => ({ name, path: name, dir: '', isFolder: false, score: 0, size: i }))
  expect(sortFileResults(rows, 'name', {}, 'asc', 3).map((item) => item.size)).toEqual([2, 1, 3])
  expect(rows[0].name).toBe('资料12')
})
