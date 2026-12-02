/**
 * Parse a web shortcut without opening the address or fetching any site metadata.
 * @param input Typed URL or domain name, optionally including a port, path or fragment.
 * @returns An HTTP(S) URL, or null for non-web schemes, credentials and invalid input.
 */
export function parsePanelWebsite(input: unknown): URL | null {
  if (typeof input !== 'string') return null
  const value = input.trim()
  if (!value || /[\s\\\u0000-\u001f\u007f]/u.test(value)) return null
  const explicit = /^https?:\/\//i.test(value)
  if (
    !explicit &&
    !/^(?:localhost|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+|\[[\da-f:]+\])(?::\d+)?(?:[/?#]|$)/iu.test(
      value
    )
  )
    return null
  try {
    // Reject an empty or credential-bearing authority before URL normalizes the input.
    const raw = explicit ? value.replace(/^https?:\/\//i, '') : value
    const authority = raw.split(/[/?#]/, 1)[0]
    if (!authority || authority.includes('@')) return null
    return new URL(explicit ? value : 'https://' + value)
  } catch {
    return null
  }
}

// Keep a permanent local globe icon, including in folder thumbnails and offline.
const websiteIcon =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" rx="9" fill="#277da1"/><g fill="none" stroke="white" stroke-width="1.7"><circle cx="18" cy="18" r="11"/><ellipse cx="18" cy="18" rx="5" ry="11"/><path d="M7 18h22M9 12.5h18M9 23.5h18"/></g></svg>'
  )

/**
 * Build a panel entry that can be launched and moved without a shortcut file.
 * @param url Validated website address.
 * @param name Optional user-supplied label.
 * @returns A serializable pinned command.
 */
export function makePanelWebsite(url: URL, name?: string) {
  return {
    type: 'panel-website',
    name: name?.trim() || url.hostname,
    path: url.href,
    icon: websiteIcon
  }
}
