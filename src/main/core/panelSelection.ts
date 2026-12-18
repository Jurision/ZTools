import { execFile } from 'node:child_process'
import { join } from 'node:path'

/**
 * Capture a bounded selection without reading or modifying any clipboard format.
 * @param hwnd Foreground owner at gesture start.
 * @param directory Compiled main entry directory.
 * @returns Selection or null for unsupported controls, timeouts and invalid results.
 */
export async function readPanelSelection(
  hwnd: number | undefined,
  directory: string
): Promise<
  | { type: 'text'; text: string }
  | { type: 'file'; files: { path: string; name: string; isDirectory: boolean }[] }
  | null
> {
  if (!hwnd || !Number.isSafeInteger(hwnd) || hwnd < 0) return null
  const executable = join(
    directory.replace(/[\\/]chunks$/, '').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'),
    'PanelSelection.exe'
  )
  return new Promise((resolve) => {
    execFile(
      executable,
      [String(hwnd)],
      { windowsHide: true, timeout: 650, maxBuffer: 256 * 1024, encoding: 'utf8' },
      (error, output) => {
        if (!error && output) {
          try {
            const value = JSON.parse(output)
            if (
              value.type === 'text' &&
              typeof value.text === 'string' &&
              value.text.trim() &&
              value.text.length <= 32768
            )
              return resolve(value)
            if (
              value.type === 'file' &&
              Array.isArray(value.files) &&
              value.files.length &&
              value.files.length <= 100 &&
              value.files.every(
                (f: any) =>
                  typeof f?.path === 'string' &&
                  typeof f.name === 'string' &&
                  typeof f.isDirectory === 'boolean'
              )
            )
              return resolve(value)
          } catch {
            /* A terminated reader may leave incomplete JSON. */
          }
        }
        resolve(null)
      }
    )
  })
}
