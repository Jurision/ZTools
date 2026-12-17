import {
  productFamily,
  registrationForTarget,
  type ApplicationRegistration
} from '@shared/applicationInstallation'
import { normalizeApplicationPath, type ApplicationIdentity } from '@shared/applicationIdentity'
import { hasSharedHost } from '@shared/recentInstallations'
import { parseInstallDay } from './appInstallTime'

/**
 * Compare a registered product name with an optional publisher-added version suffix.
 * @param name Product title or executable metadata.
 * @returns Lower-case family with release numbers removed for corroboration only.
 */
function productLabel(name = ''): string {
  return productFamily(name.replace(/\s*(?:版本|version|v)?\s*\(?\d+(?:\.\d+){1,4}[^)]*\)?$/i, ''))
}

/**
 * Some bundle registries point to the installer cache rather than the GUI application.
 * Require unique registration, unique destination and executable/folder corroboration.
 * @param app Launchable item and verified metadata.
 * @param registrations Current registrations.
 * @param uniqueNames Number of candidate destinations by label.
 * @returns Single trustworthy date owner, never used to change a launch or merge searches.
 */
function installerOwner(
  app: ApplicationIdentity,
  registrations: ApplicationRegistration[],
  uniqueNames: Map<string, number>
): ApplicationRegistration | undefined {
  const name = productLabel(app.name)
  if (!name || uniqueNames.get(name) !== 1) return
  const target = normalizeApplicationPath(app.targetPath || app.path)
  const parts = target.split('\\')
  const file = productLabel(parts.pop()?.replace(/(?:[._-]?ui)?\.exe$/i, ''))
  const folder = productLabel(parts.pop())
  const product = productLabel(app.targetProductName)
  if ((folder !== name && product !== name) || (file !== name && product !== name)) return
  const matches = registrations.filter((r) => productLabel(r.name) === name)
  if (matches.length !== 1) return
  const owner = matches[0]
  const publisher = productFamily(app.targetPublisher || '')
  const vendor = productFamily(owner.publisher || '')
  if (publisher && vendor && !publisher.includes(vendor) && !vendor.includes(publisher)) return
  if (owner.root && !/[\\/]package cache[\\/]/i.test(owner.root)) return
  return owner
}

/**
 * Attach date and suite information in one background pass. A component registration never
 * enters normal launch discovery and an Android/browser destination never inherits its host.
 * @param apps Deduplicated scan entries to enrich in place.
 * @param registrations Non-component registrations from this scan.
 * @param components Roots explicitly flagged as child packages or system components.
 * @returns No return value.
 */
export function attachInstallMetadata(
  apps: ApplicationIdentity[],
  registrations: ApplicationRegistration[],
  components: string[] = []
): void {
  const counts = new Map<string, number>()
  for (const app of apps) {
    const key = productLabel(app.name)
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const hidden = components.map(normalizeApplicationPath).filter((root) => root.length > 3)
  for (const app of apps) {
    const target = normalizeApplicationPath(app.targetPath || app.path)
    if (!target.endsWith('.exe') || hasSharedHost(app)) continue
    const direct = registrationForTarget(target, registrations)
    if (
      hidden.some(
        (root) => target.startsWith(root + '\\') && root.length > (direct?.root.length || 0)
      )
    ) {
      app.installComponent = true
      continue
    }
    const owner = direct || installerOwner(app, registrations, counts)
    if (!owner) continue
    app.installOwner = owner.id
    app.installOwnerName = owner.name
    if (owner.version && productLabel(app.name) === productLabel(owner.name))
      app.installVersion = owner.version
    // Use the same strict calendar-date validator for direct and corroborated ownership.
    const date = parseInstallDay(owner.installDate)
    if (date) app.installedAtMs = date
  }
}
