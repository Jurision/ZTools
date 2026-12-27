/* eslint-disable @typescript-eslint/no-require-imports -- Electron CommonJS main script. */
// Opt-in Windows release smoke test. Never connect to the real helper or take desktop pixels.
const { app, BrowserWindow, screen } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const wait = require('node:timers/promises').setTimeout
const root = path.resolve(__dirname, '../../.local-work')
const version = process.argv[2]
assert.match(version, /^\d{8}-\d{6}$/)
const report = path.join(root, 'wheel-smoke-' + version + '.json')
const dir = fs.mkdtempSync(path.join(root, 'wheel-smoke-'))
const preload = path.join(dir, 'fixture.cjs')
app.setPath('userData', dir)
fs.writeFileSync(
  preload,
  `
const { contextBridge } = require('electron')
let receive
contextBridge.exposeInMainWorld('ztools', {
  onSuperPanelData: f => receive = f, getPlatform: () => 'win32'
})
contextBridge.exposeInMainWorld('showFixture', () => receive({
  type: 'wheel', commands: Array(8).fill({ name: 'Test' }), selected: 0,
  prefs: { opacity: 100, accent: '#397de4', iconSize: 40, diameter: 304, deadZone: 38, showName: true }
}))
`
)
const result = { version, passed: false, samples: [] }
/** @param {number} code Exit status. @returns {void} */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- Plain JS uses JSDoc.
function finish(code) {
  fs.writeFileSync(report, JSON.stringify(result))
  app.exit(code)
}
setTimeout(() => finish(2), 20000)
app
  .whenReady()
  .then(async () => {
    const area = screen.getPrimaryDisplay().workArea
    const win = new BrowserWindow({
      show: false,
      width: 304,
      height: 304,
      alwaysOnTop: true,
      hasShadow: false,
      skipTaskbar: true,
      resizable: false,
      frame: false,
      transparent: true,
      focusable: false,
      webPreferences: { preload, backgroundThrottling: false }
    })
    win.setIgnoreMouseEvents(true)
    await win.loadFile(
      path.join(
        root,
        'releases',
        version,
        'win-unpacked/resources/app.asar/out/renderer/super-panel.html'
      ),
      { query: { wheel: '1' } }
    )
    const center = {
      x: area.x + Math.round(area.width / 2),
      y: area.y + Math.round(area.height / 2)
    }
    win.setPosition(center.x - 152, center.y - 152)
    await win.webContents.executeJavaScript('window.showFixture()')
    win.showInactive()
    if (!win.isAlwaysOnTop()) win.setAlwaysOnTop(true, 'screen-saver')
    for (const delay of [180, 650]) {
      await wait(delay)
      const b = win.getContentBounds()
      const data = (await win.webContents.capturePage()).toBitmap()
      let painted = 0
      for (let i = 3; i < data.length; i += 4) if (data[i] > 80) painted++
      result.samples.push({ painted, top: win.isAlwaysOnTop(), visible: win.isVisible() })
      assert(win.isVisible() && win.isAlwaysOnTop() && !win.isFocused())
      assert(Math.abs(b.x + b.width / 2 - center.x) <= 2)
      assert(Math.abs(b.y + b.height / 2 - center.y) <= 2)
      assert(painted > data.length / 10)
    }
    win.hide()
    assert(!win.isVisible())
    result.passed = true
    finish(0)
  })
  .catch((err) => {
    result.error = err.message
    finish(1)
  })
