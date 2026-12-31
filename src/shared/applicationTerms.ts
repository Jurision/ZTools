/**
 * Build a compact abbreviation followed by a complete word (and optional suffix words).
 * @param name Installed application name, never a plugin command.
 * @returns Search keys and inclusive offsets in the original UTF-16 string.
 */
export function mixedApplicationTerms(name: string) {
  const terms: { key: string; ranges: [number, number][] }[] = []
  if (name.length > 160 || !/^[a-z0-9 ._-]+$/i.test(name)) return terms
  const words = [...name.matchAll(/[a-z0-9]+/gi)]
  // Require two initials, so a lone letter never expands into a broad fuzzy match.
  for (let i = 2; i < Math.min(words.length, 9); i++) {
    if (words[i][0].length < 2) continue
    const key = words
      .map(([word], j) => (j < i ? word[0] : word))
      .join('')
      .toLowerCase()
    const ranges = words.map((w, j): [number, number] => [
      w.index!,
      w.index! + (j < i ? 0 : w[0].length - 1)
    ])
    terms.push({ key, ranges })
  }
  return terms
}

/**
 * Match an abbreviated English prefix without interpreting punctuation as query syntax.
 * @param terms Cached word boundaries.
 * @param input User text.
 * @returns Inclusive source ranges, or undefined for a weak or unrelated query.
 */
export function mixedApplicationMatch(
  terms: ReturnType<typeof mixedApplicationTerms>,
  input: string
) {
  if (!terms.length || input.length > 160) return
  const key = input.toLowerCase().replace(/\s+/g, '')
  if (key.length < 4) return
  for (const term of terms) {
    if (!term.key.startsWith(key)) continue
    let left = key.length
    const ranges: [number, number][] = []
    for (const [start, end] of term.ranges) {
      if (!left) break
      const size = Math.min(end - start + 1, left)
      ranges.push([start, start + size - 1])
      left -= size
    }
    return ranges
  }
  return undefined
}
