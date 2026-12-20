import { realpathSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  managedRelease,
  projectManagedRelease
} from '../../src/main/core/commandScanner/managedRelease'
import type { ApplicationIdentity } from '../../src/shared/applicationIdentity'

const current = 'D:\\new\\.local-work\\releases\\20261220-190257\\win-unpacked\\Host.exe'
const previous = 'D:\\old\\.local-work\\releases\\20261219-150000\\win-unpacked\\Host.exe'
const link = 'C:\\Programs\\Host.lnk'
const state = {
  releaseExe: current,
  retiredExecutables: [previous, current, 'C:\\Other\\Host.exe', null],
  managedLinks: [link]
}
const old: ApplicationIdentity = {
  name: 'Host',
  targetPath: previous,
  path: 'C:\\links\\' + 'a'.repeat(64) + '.lnk',
  launchSignature: 'default',
  previousLaunchPaths: ['earlier'],
  installedAtMs: 1
}
const live: ApplicationIdentity = {
  ...old,
  targetPath: current,
  path: 'C:\\links\\' + 'b'.repeat(64) + '.lnk',
  sourcePaths: [link],
  installedAtMs: 5,
  previousLaunchPaths: []
}

describe('managed activation history', () => {
  it('rejects incomplete or mismatched receipts, including a manually launched rollback', () => {
    expect(managedRelease(previous, state)).toBeUndefined()
    expect(managedRelease(current, { releaseExe: current })).toBeUndefined()
    expect(managedRelease(current, state)?.retired).toEqual(new Set([previous.toLowerCase()]))
    expect(projectManagedRelease([old, live], undefined)).toEqual([old, live])
  })
  it('routes cold cache through the running binary without mutating the stored link', () => {
    const host = managedRelease(current, state)
    const cached = { ...old, sourcePaths: [old.path, link] }
    expect(projectManagedRelease([cached], host)).toEqual([cached])
    expect(projectManagedRelease([cached], host, true)).toMatchObject([
      { targetPath: current, path: current, previousLaunchPaths: ['earlier', old.path] }
    ])
    expect(cached.targetPath).toBe(previous)
  })
  it('preserves usage and dates across verified replacements while protecting other launches', () => {
    const host = managedRelease(current, state)
    const independent = [
      { ...old, sourcePaths: ['C:\\My\\custom.lnk'] },
      { ...old, runAsAdmin: true },
      { ...old, argumentSignature: 'profile' },
      { ...old, installationIdentity: 'other' },
      { ...old, path: previous },
      { ...old, targetPath: 'C:\\Other\\Host.exe' },
      { ...old, launchSignature: undefined }
    ]
    expect(projectManagedRelease([old, live, ...independent], host)).toEqual([
      { ...live, previousLaunchPaths: [old.path, 'earlier'], installedAtMs: 1 },
      ...independent
    ])
    expect(live.installedAtMs).toBe(5)
  })
  it('matches junctions once, without trusting a matching timestamp on another installation', () => {
    const host = managedRelease(current, state)
    const migrated = { ...old, targetPath: previous.replace('D:', 'C:') }
    const separate = { ...old, targetPath: previous.replace('D:', 'E:') }
    const spy = vi
      .spyOn(realpathSync, 'native')
      .mockImplementation((value) => String(value).replace(/^c:/i, 'D:'))
    try {
      for (let i = 0; i < 2; i++) {
        const result = projectManagedRelease([migrated, separate, live], host)
        expect(result.map((r) => r.targetPath)).toEqual([separate.targetPath, current])
      }
      expect(spy).toHaveBeenCalledTimes(3)
    } finally {
      spy.mockRestore()
    }
  })
})
