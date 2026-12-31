const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const prettier = require('prettier')

/**
 * Read paths as NUL-delimited records, including spaces and Unicode.
 * @param {string[]} args Git diff switches.
 * @returns {string[]} Changed paths.
 */
function paths(args) {
  return execFileSync('git', ['diff', ...args, '--name-only', '-z'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
}

/**
 * Restrict formatting to tracked files whose entire content was staged.
 * @returns {Promise<void>} Resolves after all changed index entries are updated.
 */
async function formatStaged() {
  const partial = new Set(paths([]))
  for (const file of paths(['--cached', '--diff-filter=ACMR'])) {
    if (partial.has(file) || !fs.lstatSync(file).isFile()) continue
    const info = await prettier.getFileInfo(file, { ignorePath: ['.gitignore', '.prettierignore'] })
    if (info.ignored || !info.inferredParser) continue
    const source = fs.readFileSync(file, 'utf8')
    const formatted = await prettier.format(source, {
      ...(await prettier.resolveConfig(file, { editorconfig: true })),
      filepath: file
    })
    // Leave concurrent editor changes untouched.
    if (formatted === source || fs.readFileSync(file, 'utf8') !== source) continue
    fs.writeFileSync(file, formatted)
    execFileSync('git', ['--literal-pathspecs', 'add', '--', file])
  }
}
formatStaged().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
