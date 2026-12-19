import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const imageTypes: Record<string, string> = {
  '.png': 'png',
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
  '.webp': 'webp',
  '.gif': 'gif',
  '.bmp': 'bmp',
  '.avif': 'avif'
}
const texts = new Set(
  '.txt .md .log .csv .json .xml .yaml .yml .ini .ts .js .css .html .py .sql .vue .c .cpp .h .rs .java .toml'.split(
    ' '
  )
)

// WinRT rasterizes only one page. The PDF and any active content never enter the host renderer.
const pdfScript = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null=[Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null=[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$methods=[System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object {$_.Name -eq 'AsTask' -and $_.GetParameters().Length -eq 1}
function Wait-PdfTask($op,[type]$type){
 $method=$methods|Where-Object {$_.IsGenericMethod -and $_.GetGenericArguments().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'}|Select-Object -First 1
 $method.MakeGenericMethod($type).Invoke($null,@($op)).GetAwaiter().GetResult()
}
$f=Wait-PdfTask ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:ZTOOLS_PREVIEW_PATH)) ([Windows.Storage.StorageFile])
$d=Wait-PdfTask ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($f)) ([Windows.Data.Pdf.PdfDocument])
$p=$d.GetPage([uint32]$env:ZTOOLS_PREVIEW_PAGE)
$s=[Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
$o=[Windows.Data.Pdf.PdfPageRenderOptions]::new()
if($p.Size.Height -gt $p.Size.Width){$o.DestinationHeight=1500}else{$o.DestinationWidth=1500}
$method=$methods|Where-Object {$_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'}|Select-Object -First 1
$null=$method.Invoke($null,@($p.RenderToStreamAsync($s,$o))).GetAwaiter().GetResult()
$s.Seek(0)
$b=[IO.MemoryStream]::new()
[IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($s).CopyTo($b)
[Console]::Write([string]$d.PageCount+','+[Convert]::ToBase64String($b.ToArray()))
$p.Dispose()
$s.Dispose()
`
/**
 * Load a bounded, inert representation for an explicit preview action.
 * @param file Selected path from the recent result set.
 * @param page Zero-based PDF page number.
 * @param root Optional test profile boundary.
 * @returns Text, image or a short inline error.
 */
export async function previewFile(file: string, page = 0, root?: string) {
  try {
    if (
      !path.isAbsolute(file) ||
      file.startsWith('\\\\') ||
      file.startsWith('//') ||
      !Number.isSafeInteger(page) ||
      page < 0
    )
      return { error: '仅支持本地文件' }
    const ext = path.extname(file).toLowerCase()
    if (!texts.has(ext) && !imageTypes[ext] && ext !== '.pdf')
      return { error: '暂不支持这种格式的预览' }
    const real = await fs.realpath(file)
    if (real.startsWith('\\\\') || path.extname(real).toLowerCase() !== ext)
      return { error: '不支持此链接' }
    if (root !== undefined) {
      if (!root) return { error: '缺少测试目录' }
      const rel = path.relative(await fs.realpath(root), real)
      if (path.isAbsolute(rel) || rel.startsWith('..')) return { error: '超出测试目录' }
    }
    const info = await fs.stat(real)
    if (!info.isFile()) return { error: '请选择文件' }
    if (ext === '.pdf') {
      if (process.platform !== 'win32' || info.size > 64 * 1024 * 1024)
        return { error: '仅支持 Windows 上 64 MB 以内的 PDF' }
      const executable = path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe'
      )
      const { stdout } = await run(
        executable,
        ['-NoProfile', '-NonInteractive', '-Command', pdfScript],
        {
          windowsHide: true,
          timeout: 9000,
          maxBuffer: 12 * 1024 * 1024,
          env: { ...process.env, ZTOOLS_PREVIEW_PATH: real, ZTOOLS_PREVIEW_PAGE: String(page) }
        }
      )
      const [count, png] = stdout.trim().split(',')
      if (!png?.startsWith('iVBOR') || !(Number(count) > 0)) return { error: 'PDF 无法预览' }
      return { image: 'data:image/png;base64,' + png, pages: Number(count) }
    }
    const limit = texts.has(ext) ? 65536 : 8 * 1024 * 1024
    if (!texts.has(ext) && info.size > limit) return { error: '图片超过 8 MB，请直接打开' }
    const handle = await fs.open(real, 'r')
    try {
      const data = Buffer.alloc(Math.min(limit, info.size))
      const { bytesRead } = await handle.read(data, 0, data.length, 0)
      const bytes = data.subarray(0, bytesRead)
      if (imageTypes[ext])
        return { image: 'data:image/' + imageTypes[ext] + ';base64,' + bytes.toString('base64') }
      const text = new TextDecoder(
        bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : 'utf-8'
      ).decode(bytes)
      return { text: text + (info.size > limit ? '\n…（仅预览前 64 KB）' : '') }
    } finally {
      await handle.close()
    }
  } catch {
    return { error: '无法预览，请检查文件是否可用或已加密' }
  }
}
