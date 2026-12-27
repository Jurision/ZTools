import { it, expect, vi } from 'vitest'
import { guideVisible, dismissGuide, tips } from '../../src/shared/featureGuide'
it('remembers each lesson independently between openings', () => {
  const data = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, v: string) => data.set(key, v)
  })
  try {
    for (const topic of Object.keys(tips) as (keyof typeof tips)[]) {
      expect(guideVisible(topic)).toBe(true)
      expect(guideVisible(topic)).toBe(true)
      dismissGuide(topic)
      expect(guideVisible(topic)).toBe(false)
    }
  } finally {
    vi.unstubAllGlobals()
  }
})
