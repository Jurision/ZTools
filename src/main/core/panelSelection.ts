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
  const executable = readerPath(directory)
  return runReader(executable, hwnd)
}

/**
 * Resolve the packaged or development helper.
 * @param directory Main bundle directory.
 * @returns Absolute native reader path.
 */
function readerPath(directory: string): string {
  return join(
    directory.replace(/[\\/]chunks$/, '').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'),
    'PanelSelection.exe'
  )
}

/**
 * Read without changing focus or sending keyboard events.
 * @param executable Local helper path.
 * @param hwnd Target window.
 * @returns Validated selection or null.
 */
function runReader(executable: string, hwnd: number): ReturnType<typeof readPanelSelection> {
  return new Promise((resolve) => {
    execFile(
      executable,
      [String(hwnd)],
      { windowsHide: true, timeout: 1100, maxBuffer: 256 * 1024, encoding: 'utf8' },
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

const copyErrors: Record<string, string> = {
  busy: '请松开按键后重试',
  formats: '剪贴板含无法安全还原的格式，请手动复制',
  changed: '剪贴板已被其他应用更改，已停止取词',
  restore: '原剪贴板未能完整恢复，请检查剪贴板历史',
  empty: '未取到文字，请重新选中后再试'
}

/**
 * Request one user-initiated copy from the verified original window, with no clipboard data in IPC arguments.
 * @param hwnd Window captured before the panel opened.
 * @param pid Process captured at gesture start.
 * @param directory Main bundle directory.
 * @returns Fresh text or a safe local explanation.
 */
export async function copyPanelSelection(
  hwnd: number,
  pid: number,
  directory: string
): Promise<{ text: string } | { error: string }> {
  const denied = { error: '无法在此处安全取词，请手动复制' }
  if (![hwnd, pid].every((n) => Number.isSafeInteger(n) && n > 0)) return denied
  return new Promise((resolve) => {
    // The helper owns the clipboard transaction, including restoration before it responds.
    execFile(
      readerPath(directory),
      [String(hwnd), 'copy', String(pid)],
      { windowsHide: true, timeout: 5000, maxBuffer: 256 * 1024, encoding: 'utf8' },
      (error, output) => {
        if (!error && output) {
          try {
            const data = JSON.parse(output)
            if (
              data?.type === 'text' &&
              typeof data.text === 'string' &&
              data.text.trim() &&
              data.text.length <= 32768
            )
              return resolve({ text: data.text })
            if (Object.prototype.hasOwnProperty.call(copyErrors, data?.error))
              return resolve({ error: copyErrors[data.error] })
          } catch {
            /* No fallback to old clipboard data. */
          }
        }
        resolve(denied)
      }
    )
  })
}
