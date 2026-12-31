import { stat } from 'node:fs/promises'
import { win32 } from 'node:path'
type Route = {
  path?: string
  previousLaunchPaths?: string[]
  launchVariants?: { path?: string }[]
  targetPath?: string
}
const local = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-z]:[\\/][^:*?"<>|]+\.(exe|lnk)$/i.test(s)
const key = (s: string) => win32.normalize(s).toLowerCase()
async function state(file: string) {
  try {
    return (await stat(file)).isFile() ? 'present' : 'unknown'
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unknown'
  }
}
// Only explicit scanner migrations authorize redirecting a retired path. Never use display names.
export async function panelLaunchPath(
  path: string,
  read: () => Route[],
  probe = state,
  readLink?: (path: string) => { target: string; args?: string }
): Promise<string> {
  if (!local(path)) return path
  const id = key(path)
  try {
    const rows = read()
    if (!Array.isArray(rows)) return path
    let owner: Route | undefined
    for (const row of rows) {
      if (
        (local(row?.path) && key(row.path) === id) ||
        row?.launchVariants?.some((v) => local(v?.path) && key(v.path) === id)
      )
        return path
      if (!row?.previousLaunchPaths?.some((s) => local(s) && key(s) === id)) continue
      if (owner) return path
      owner = row
    }
    if (!owner || !local(owner.path)) return path
    const replacement = owner.path
    if ((await probe(replacement)) !== 'present') return path
    if (
      owner.targetPath &&
      (!local(owner.targetPath) || (await probe(owner.targetPath)) !== 'present')
    )
      return path
    const original = await probe(path)
    if (original === 'missing') return replacement
    if (
      original === 'present' &&
      readLink &&
      /\\application-launchers\\[0-9a-f]{64}\.lnk$/i.test(id)
    ) {
      const link = readLink(path)
      if (!link.args && local(link.target) && (await probe(link.target)) === 'missing')
        return replacement
    }
  } catch {
    /* fall back to the user's original command */
  }
  return path
}
