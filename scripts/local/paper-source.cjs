/* eslint-disable @typescript-eslint/no-require-imports -- Local CommonJS builder. */
const crypto = require('node:crypto')
const asar = require('@electron/asar')
const digest = 'f501c6389c211754cf459253c9e6f9d204b44d59cc65b08b29e30665a535a54a'
/** Verify editor bytes before applying hooks. Never execute an unfamiliar bundle.
 * @param {string} requested Newly installed archive.
 * @param {string} baseline Last compatible archive.
 * @param {Function} read Extractor.
 * @returns {object} Selected source and verified editor.
 */
exports.selectSource = (requested, baseline, read = asar.extractFile) => {
  for (const source of new Set([requested, baseline])) {
    try {
      const raw = read(source, 'index.js')
      for (const original of [
        raw,
        Buffer.from(
          raw
            .toString()
            .replace(/^\uFEFF/, '')
            .replace(/\r\n/g, '\n')
        )
      ]) {
        if (crypto.createHash('sha256').update(original).digest('hex') === digest) {
          if (source !== requested)
            console.warn('Calculator changed. Using last compatible local editor.')
          return { source, original }
        }
      }
    } catch {}
  }
  throw new Error('Unsupported original calculator build; no output written')
}
