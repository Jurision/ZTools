import { app, dialog, shell } from 'electron'
import './core/appData/configureAppDataRoot'
import { updateToken } from './core/updateQuit'
import {
  checkRuntimeCompatibility,
  EXPECTED_ELECTRON_VERSION,
  FULL_INSTALL_RELEASE_URL
} from './runtimeCompatibility'

if (process.platform === 'win32') {
  app.setAppUserModelId('top.z-tools')

  // 在 app ready 前禁用透明 HWND 扩展，避免原生窗口与网页渲染区高度不一致造成底部灰条和搜索框裁切。
  // 合并已有禁用项，保留外部传入的 Chromium 特性配置。
  const disabledFeatures = app.commandLine.getSwitchValue('disable-features')
  app.commandLine.appendSwitch(
    'disable-features',
    disabledFeatures
      ? `${disabledFeatures},EnableTransparentHwndEnlargement`
      : 'EnableTransparentHwndEnlargement'
  )
}

// Explorer supplies one absolute argument per selected shell item. Preserve argv order over IPC.
const sendToFlag = '--ztools-send-to-panel'
const marker = process.platform === 'win32' ? process.argv.indexOf(sendToFlag) : -1
const panelPaths = marker < 0 ? null : process.argv.slice(marker + 1)
const update =
  process.platform === 'win32' ? updateToken(process.argv.slice(app.isPackaged ? 1 : 2)) : null
// 只有 Windows 登录入口携带此标记，手动启动仍可处理升级和文件请求。
const quietLogin = process.platform === 'win32' && process.argv[1] === '--ztools-quiet-login'
const gotTheLock = app.requestSingleInstanceLock({ panelPaths, update, quietLogin })
const runtimeCompatibility = checkRuntimeCompatibility({
  platform: process.platform,
  isPackaged: app.isPackaged,
  runtimeElectronVersion: process.versions.electron
})

async function showBlockingRuntimePrompt(): Promise<void> {
  try {
    await app.whenReady()
    const result = await dialog.showMessageBox({
      type: 'warning',
      title: '需要更新 ZTools',
      message: '当前版本需要升级后才能继续使用',
      detail:
        'ZTools 的基础组件已经升级，当前版本无法直接完成更新。请安装最新完整版本，您的数据、设置和插件都会保留。',
      buttons: ['下载最新版本', '退出应用'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    })

    if (result.response === 0) await shell.openExternal(FULL_INSTALL_RELEASE_URL)
  } catch (error) {
    console.error('[Bootstrap] 显示 Electron 兼容性提示失败:', error)
  } finally {
    app.exit(0)
  }
}

// An update signal must never start a fresh launcher when the old host has already exited.
if (!gotTheLock || update !== null) {
  app.exit(0)
} else if (runtimeCompatibility.blocked) {
  console.error(
    `[Bootstrap] 阻止启动: ${runtimeCompatibility.reason}; target=${EXPECTED_ELECTRON_VERSION}`
  )
  // 保持不兼容版本的启动保护，将交互提示留给下次手动启动。
  if (quietLogin) app.exit(0)
  else void showBlockingRuntimePrompt()
} else {
  const startup = import('./appMain')
  app.on('second-instance', (_event, argv, _cwd, data) => {
    // 登录与用户手动打开重叠时不唤起已经运行的面板。
    if ((data as { quietLogin?: boolean } | undefined)?.quietLogin) return
    const token = (data as { update?: unknown } | undefined)?.update
    if (typeof token === 'string') {
      void startup
        .then(({ requestUpdateQuit }) => requestUpdateQuit(token))
        .catch((error) => console.error('[Update] Quit request failed:', error))
      return
    }
    const paths = (data as { panelPaths?: unknown } | undefined)?.panelPaths
    void startup
      .then(({ handleSecondInstance }) =>
        handleSecondInstance(
          argv,
          Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : null
        )
      )
      .catch((error) => console.error('[Bootstrap] 第二实例请求失败:', error))
  })
  void startup
    .then(({ receivePanelPaths }) => {
      if (panelPaths !== null) receivePanelPaths(panelPaths)
    })
    .catch((error) => {
      console.error('[Bootstrap] 加载主程序失败:', error)
      app.exit(1)
    })
}
