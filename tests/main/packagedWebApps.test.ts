import { describe, expect, it } from 'vitest'
import { mergePackagedWebApps } from '../../src/main/core/commandScanner/packagedWebApps'

describe('provisioned Store applications', () => {
  it('propagates system status independently from optional web identities and leaves user applications intact', () => {
    const system = { name: 'OS tool', path: 'uwp:Example.System_vendor!Tool' }
    const user = { name: 'Drawing', path: 'uwp:Example.Drawing_vendor!App' }
    const results = mergePackagedWebApps(
      [system, user],
      [
        { appId: 'Example.System_vendor!Tool', component: true },
        { appId: 'Example.System_vendor!Tool', identity: 'b'.repeat(64), store: true }
      ]
    )
    expect(results.find((app) => app.path === system.path)).toMatchObject({
      installComponent: true,
      webApplicationIdentity: 'b'.repeat(64)
    })
    expect(results.find((app) => app.path === user.path)).not.toHaveProperty('installComponent')
    expect(system).not.toHaveProperty('installComponent')
  })
})
