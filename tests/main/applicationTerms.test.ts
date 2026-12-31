import { settlePanelCapture } from '../../src/main/core/panelCapture'
import { expect, it, vi } from 'vitest'
import { deduplicateApplications } from '../../src/shared/applicationIdentity'
import {
  annotateApplicationChoices,
  inlineApplicationDetail
} from '../../src/shared/applicationPresentation'
import { rankApplications } from '../../src/renderer/src/composables/homeApplications'
import { deduplicateResults } from '../../src/shared/commandResults'

it('merges equivalent translated launchers, preserving different arguments and app IDs', () => {
  const a = {
    path: 'X:/Fixtures/One.lnk',
    targetPath: 'X:/Fixtures/one.exe',
    launchSignature: 'same',
    name: 'Editor'
  }
  const b = { ...a, path: 'X:/Fixtures/Two.lnk', name: '编辑器' }
  expect(deduplicateApplications([a, b])).toHaveLength(1)
  expect(deduplicateApplications([a, { ...b, launchSignature: 'other' }])).toHaveLength(2)
  expect(
    deduplicateApplications([
      { ...a, applicationId: 'one' },
      { ...b, applicationId: 'two' }
    ])
  ).toHaveLength(2)
})
it('labels independent sources only for collisions', () => {
  const a = { name: 'Example', path: 'D:/Example.exe', targetVersion: '2.1' }
  const group = annotateApplicationChoices([
    a,
    { ...a, path: 'uwp:app!id' },
    { ...a, path: 'C:/Android/AndrowsLauncher.exe' }
  ])
  expect(group.map(inlineApplicationDetail)).toEqual(['桌面版', '商店', '应用宝'])
  expect(inlineApplicationDetail(annotateApplicationChoices(group.slice(0, 1))[0])).toBeUndefined()
})
it('prefers word starts to incidental substrings and preserves different targets', () => {
  const apps = ['Management', 'Vendor Gem', 'Gemini'].map((name) => ({
    type: 'direct',
    subType: 'app',
    path: name,
    name
  }))
  expect(rankApplications(apps, 'gem').map((a) => a.name)).toEqual([
    'Gemini',
    'Vendor Gem',
    'Management'
  ])
  const s = { subType: 'system-setting', targetId: 'wifi', path: 'a', name: 'a' }
  expect(
    deduplicateResults([s, { ...s, path: 'b', name: 'b' }, { ...s, targetId: 'other' }])
  ).toHaveLength(2)
})

it('allows the panel host to leave the screen before capture', async () => {
  vi.useFakeTimers()
  try {
    const host = { isDestroyed: () => false, isVisible: () => true, hide: vi.fn() }
    const capture = vi.fn()
    const run = settlePanelCapture(host).then(capture)
    expect(host.hide).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(119)
    expect(capture).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await run
    expect(capture).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})
