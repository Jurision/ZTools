const sensitive =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|password|passwd|secret|appsecret|token|access[_-]?token|refresh[_-]?token|api[_-]?key|app[_-]?key|client[_-]?secret|query|content|body|headers|data|payload|querydata|searchquery|clipboardcontent|preview|pastedtext|pastedimage|pastedfiles|messages|prompt|input|text)$/i

/**
 * Make a bounded copy for all transports. Never invoke getters or stringify arbitrary objects.
 * @param value Untrusted log argument.
 * @param depth Current nesting.
 * @returns Redacted scalar, array or plain object.
 */
export function privateLogValue(value: unknown, depth = 0): unknown {
  try {
    if (typeof value === 'string')
      return value
        .replace(/\bBearer\s+[^\s"',;]+/gi, 'Bearer [hidden]')
        .replace(/\bsk-[\w-]{12,}/g, '[hidden]')
        .replace(
          /((?:api[_-]?key|password|appsecret|access[_-]?token|refresh[_-]?token|authorization|secret|token|payload|searchquery|pastedtext|clipboardcontent|preview)["']?\s*[:=]\s*).*/gis,
          '$1[hidden]'
        )
    if (value == null || typeof value === 'number' || typeof value === 'boolean') return value
    if (depth >= 5 || typeof value !== 'object') return '[omitted]'
    if (value instanceof Error) return privateLogValue(value.stack || value.message, depth + 1)
    if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return '[binary]'
    const copy: Record<string, unknown> = {}
    for (const key of Object.keys(value).slice(0, 80)) {
      if (key === '__proto__' || key === 'toString' || key === 'constructor') continue
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      copy[key] =
        sensitive.test(key) || !descriptor || !('value' in descriptor)
          ? '[hidden]'
          : privateLogValue(descriptor.value, depth + 1)
    }
    return Array.isArray(value) ? Object.values(copy) : copy
  } catch {
    return '[omitted]'
  }
}

/**
 * Strip free-form context from clipboard and plugin calls before file, console and debug delivery.
 * @param args Original logging arguments.
 * @returns Independent log arguments with private fields removed.
 */
export function privateLog(args: unknown[]): unknown[] {
  if (
    typeof args[0] === 'string' &&
    /^\[(?:Clipboard|Redirect|Plugin\]\[MainPush)\]/i.test(args[0])
  )
    return [privateLogValue(args[0].split(/[:：]/, 1)[0])]
  return args.map((value) => privateLogValue(value))
}
