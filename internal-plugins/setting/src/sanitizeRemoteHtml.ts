import DOMPurify from 'dompurify'

/**
 * Keep remote release notes and marketplace descriptions display-only.
 * @param html Rendered Markdown from an external source.
 * @returns Sanitized HTML for the two renderer entry points.
 */
export function sanitizeRemoteHtml(html: string): string {
  // Remote markup must not add controls or override the host layout.
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'],
    FORBID_ATTR: ['style', 'autofocus', 'contenteditable']
  })
}
