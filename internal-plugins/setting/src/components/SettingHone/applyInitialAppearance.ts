import { applyPrimaryColor, normalizePrimaryColor, normalizeWindowMaterial } from '@/utils'

type AppearanceSettings = {
  primaryColor?: unknown
  customColor?: unknown
  windowMaterial?: unknown
}

export type ApplyInitialAppearanceDeps = {
  dbGet: (key: string) => Promise<AppearanceSettings | undefined>
  isWindows: boolean
}

/**
 * 仅读取设置页自己的外观。宿主已在启动时应用原生主题和材质。
 * @param deps 本地配置读取入口和平台信息
 * @returns 设置页的样式初始化完成
 */
export async function applyInitialAppearance(deps: ApplyInitialAppearanceDeps): Promise<void> {
  // 启动时从通用设置读取外观，保持与设置页持久化字段一致。
  const data = await deps.dbGet('settings-general')
  const primaryColor = normalizePrimaryColor(data?.primaryColor)
  const customColor = typeof data?.customColor === 'string' ? data.customColor : undefined

  applyPrimaryColor(primaryColor, customColor)

  if (!deps.isWindows) {
    return
  }

  // 窗口材质仅在 Windows 生效，且需兼容旧版本或异常持久化值。
  const material = normalizeWindowMaterial(data?.windowMaterial)
  // 仅用户修改材质时才通知宿主，避免重建其他插件窗口的合成背景。
  document.documentElement.setAttribute('data-material', material)
}
