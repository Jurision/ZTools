<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useToast } from '@/components'
import licenseText from '../../../../../LICENSE?raw'
import {
  GITHUB_LATEST_RELEASE_URL,
  GITHUB_RELEASES_URL,
  GITHUB_REPOSITORY_URL
} from '@shared/updateSource'

const { info, error, confirm } = useToast()

const appVersion = ref('')
const isCheckingUpdate = ref(false)
const autoCheckUpdate = ref(true)
const receiveBetaUpdates = ref(false)
const showUpdateOptions = ref(false)
const showBetaUpdateOption = computed(
  () => appVersion.value !== '' && appVersion.value !== '未知' && !appVersion.value.includes('-')
)

onMounted(async () => {
  await getAppVersion()
  await loadAutoCheckSetting()
  window.addEventListener('click', closeUpdateOptions)
  window.addEventListener('keydown', handleUpdateOptionsKeydown, true)
})

onUnmounted(() => {
  window.removeEventListener('click', closeUpdateOptions)
  window.removeEventListener('keydown', handleUpdateOptionsKeydown, true)
})

async function getAppVersion(): Promise<void> {
  try {
    appVersion.value = await window.ztools.internal.getAppVersion()
  } catch (err) {
    console.error('获取版本失败:', err)
    appVersion.value = '未知'
  }
}

async function handleCheckUpdate(): Promise<void> {
  if (isCheckingUpdate.value) return
  isCheckingUpdate.value = true

  try {
    const result = await window.ztools.internal.updaterCheckUpdate()
    if (result.migrationRequired) {
      const shouldOpenRelease = await confirm({
        title: '需要更新 ZTools',
        message:
          '当前版本使用的是较早的更新方式，请安装一次最新完整版本。您的数据、设置和插件都会保留。',
        type: 'info',
        confirmText: '下载最新版本',
        cancelText: '稍后'
      })
      if (shouldOpenRelease) {
        window.ztools.shellOpenExternal(result.releaseUrl || GITHUB_LATEST_RELEASE_URL)
      }
      return
    }
    if (!result.hasUpdate) {
      if (result.error) {
        error('检查更新出错: ' + result.error)
      } else {
        info('当前已是最新版本')
      }
    }
  } catch (err: any) {
    console.error('检查更新失败:', err)
    error('检查更新失败: ' + (err.message || '未知错误'))
  } finally {
    isCheckingUpdate.value = false
  }
}

/**
 * 仅从定制版仓库打开更新记录或源码。
 * @param target 要打开的项目页面。
 * @returns 无返回值。
 */
function openProject(target: 'releases' | 'repo'): void {
  // 与检查更新共用仓库配置，避免入口再次分离。
  window.ztools.shellOpenExternal(
    target === 'releases' ? GITHUB_RELEASES_URL : GITHUB_REPOSITORY_URL
  )
}

async function loadAutoCheckSetting(): Promise<void> {
  try {
    const data = await window.ztools.internal.dbGet('settings-general')
    if (data) {
      autoCheckUpdate.value = data.autoCheckUpdate ?? true
      receiveBetaUpdates.value = data.receiveBetaUpdates === true
    }
  } catch (err) {
    console.error('加载自动更新设置失败:', err)
  }
}

async function handleAutoCheckUpdateChange(): Promise<void> {
  try {
    // 更新数据库中的设置
    const data = (await window.ztools.internal.dbGet('settings-general')) || {}
    data.autoCheckUpdate = autoCheckUpdate.value
    await window.ztools.internal.dbPut('settings-general', data)
    // 通知主进程
    await window.ztools.internal.updaterSetAutoCheck(autoCheckUpdate.value)
  } catch (err) {
    console.error('更新自动检查更新设置失败:', err)
  }
}

/**
 * 打开或关闭更新高级选项菜单，并阻止当前点击触发外部关闭监听。
 * @param event 三点按钮的点击事件。
 * @returns 无返回值。
 */
function toggleUpdateOptions(event: MouseEvent): void {
  event.stopPropagation()
  showUpdateOptions.value = !showUpdateOptions.value
}

/**
 * 关闭更新高级选项菜单。
 * @returns 无返回值。
 */
function closeUpdateOptions(): void {
  showUpdateOptions.value = false
}

/**
 * 在更新高级选项打开时响应 Esc 键关闭菜单。
 * @param event 窗口键盘事件。
 * @returns 无返回值。
 */
function handleUpdateOptionsKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !showUpdateOptions.value) return
  event.stopPropagation()
  closeUpdateOptions()
}

/**
 * 保存 Beta 更新订阅偏好，并在开启时立即检查一次新版本。
 * @returns 设置保存和可选更新检查完成后的 Promise。
 */
async function handleReceiveBetaUpdatesChange(): Promise<void> {
  try {
    // 与自动检查更新共用设备级设置，确保自动和手动检查读取同一状态。
    const data = (await window.ztools.internal.dbGet('settings-general')) || {}
    data.receiveBetaUpdates = receiveBetaUpdates.value
    await window.ztools.internal.dbPut('settings-general', data)

    // 开启订阅后立即检查，避免用户等待下一次定时检查。
    if (receiveBetaUpdates.value && autoCheckUpdate.value) {
      await window.ztools.internal.updaterCheckUpdate()
    }
  } catch (err) {
    console.error('更新 Beta 版本订阅设置失败:', err)
    error('Beta 更新设置保存失败')
  }
}
</script>
<template>
  <div class="content-panel">
    <!-- 右上角自动检查更新 -->
    <div class="auto-update-row">
      <label class="auto-update-label" for="auto-check-update">自动检查更新</label>
      <label class="toggle">
        <input
          id="auto-check-update"
          v-model="autoCheckUpdate"
          type="checkbox"
          @change="handleAutoCheckUpdateChange"
        />
        <span class="toggle-slider"></span>
      </label>
      <div v-if="showBetaUpdateOption" class="update-options-wrapper" @click.stop>
        <button
          class="icon-btn update-options-button"
          type="button"
          title="更新选项"
          aria-label="更新选项"
          :aria-expanded="showUpdateOptions"
          @click="toggleUpdateOptions"
        >
          <div class="i-z-more" />
        </button>
        <Transition name="update-options">
          <div v-if="showUpdateOptions" class="update-options-menu">
            <div class="update-options-copy">
              <span>接收 Beta 版本更新</span>
              <small>开启后，正式版也会接收测试版本</small>
            </div>
            <label class="toggle beta-update-toggle">
              <input
                v-model="receiveBetaUpdates"
                type="checkbox"
                @change="handleReceiveBetaUpdatesChange"
              />
              <span class="toggle-slider"></span>
            </label>
          </div>
        </Transition>
      </div>
    </div>

    <div class="about-container">
      <!-- Logo -->
      <div class="about-logo">
        <img src="/logo.png" alt="ZTools" draggable="false" />
      </div>

      <!-- 应用名称 -->
      <h1 class="about-title">ZTools</h1>

      <!-- 版本号 -->
      <div class="about-version">v{{ appVersion }} · Jurision 定制版</div>

      <!-- 检查更新按钮 -->
      <button class="check-update-btn" :disabled="isCheckingUpdate" @click="handleCheckUpdate">
        <svg v-if="!isCheckingUpdate" width="18" height="18" viewBox="0 0 24 24" fill="none">
          <path
            d="M23 4V10H17"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <path
            d="M20.49 15C19.84 16.8399 18.6096 18.4187 16.9842 19.4985C15.3588 20.5783 13.4315 21.1006 11.4952 20.9866C9.55886 20.8726 7.70756 20.1286 6.22015 18.8667C4.73274 17.6047 3.6894 15.8932 3.24965 13.9901C2.8099 12.087 2.99716 10.0952 3.78477 8.30479C4.57238 6.51435 5.91702 5.02117 7.61403 4.04909C9.31105 3.07702 11.27 2.67856 13.2091 2.91282C15.1481 3.14708 16.9632 4.0015 18.36 5.35L23 10"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <svg v-else class="spinning" width="18" height="18" viewBox="0 0 24 24" fill="none">
          <path d="M12 2V6" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          <path
            d="M12 18V22"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            opacity="0.3"
          />
          <path
            d="M4.93 4.93L7.76 7.76"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
          />
          <path
            d="M16.24 16.24L19.07 19.07"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            opacity="0.3"
          />
          <path
            d="M2 12H6"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            opacity="0.5"
          />
          <path
            d="M18 12H22"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            opacity="0.5"
          />
          <path
            d="M4.93 19.07L7.76 16.24"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            opacity="0.3"
          />
          <path
            d="M16.24 7.76L19.07 4.93"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
          />
        </svg>
        {{ isCheckingUpdate ? '检查中...' : '检查更新' }}
      </button>

      <nav class="about-links" aria-label="项目链接">
        <button type="button" @click="openProject('releases')">更新日志</button>
        <span aria-hidden="true">·</span>
        <button type="button" @click="openProject('repo')">GitHub 仓库</button>
      </nav>
      <details class="about-license">
        <summary>开源许可与致谢</summary>
        <p>本定制版由 Jurision 维护，基于 ZTools 开发。感谢原作者 Zing 和所有开源贡献者。</p>
        <pre>{{ licenseText }}</pre>
      </details>
    </div>
  </div>
</template>

<style scoped>
.content-panel {
  position: relative;
  height: 100%;
  overflow-y: auto;
}

.about-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 64px 20px 28px;
  box-sizing: border-box;
}

.about-logo {
  width: 76px;
  height: 76px;
  margin-bottom: 16px;
}

.about-logo img {
  width: 100%;
  height: 100%;
  border-radius: 17px;
  box-shadow: 0 4px 24px rgba(0, 0, 0, 0.12);
}

.about-title {
  font-size: 28px;
  font-weight: 700;
  color: var(--text-color);
  margin: 0 0 6px;
}

.about-version {
  font-size: 14px;
  color: var(--text-secondary);
  margin-bottom: 28px;
}

/* 检查更新按钮 */
.check-update-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 32px;
  border-radius: 10px;
  border: none;
  background: #10b981;
  color: var(--text-on-primary);
  font-size: 15px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
  margin-bottom: 24px;
}

.check-update-btn:hover:not(:disabled) {
  opacity: 0.9;
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(16, 185, 129, 0.3);
}

.check-update-btn:active:not(:disabled) {
  transform: translateY(0);
}

.check-update-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.spinning {
  animation: spin 1s linear infinite;
}

/* 自动检查更新 */
.auto-update-row {
  position: absolute;
  top: 16px;
  right: 20px;
  display: flex;
  align-items: center;
  gap: 8px;
  z-index: 1;
}

.auto-update-label {
  font-size: 13px;
  color: var(--text-secondary);
}

.update-options-wrapper {
  position: relative;
}

.update-options-button {
  font-size: 17px;
}

.update-options-button:hover,
.update-options-button[aria-expanded='true'] {
  background: var(--hover-bg);
  color: var(--primary-color);
}

.update-options-menu {
  position: absolute;
  top: calc(100% + 7px);
  right: 0;
  width: min(276px, calc(100vw - 52px));
  display: flex;
  align-items: center;
  gap: 18px;
  box-sizing: border-box;
  border: 1px solid var(--divider-color);
  border-radius: 7px;
  background: var(--dialog-bg);
  box-shadow: 0 10px 28px var(--shadow-color);
  padding: 13px 14px;
  color: var(--text-color);
}

.update-options-copy {
  min-width: 0;
  flex: 1;
  display: grid;
  gap: 4px;
}

.update-options-copy span {
  font-size: 13px;
  font-weight: 600;
}

.update-options-copy small {
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.45;
}

.beta-update-toggle {
  flex: none;
}

.update-options-enter-active,
.update-options-leave-active {
  transition:
    opacity 0.15s ease,
    transform 0.15s ease;
}

.update-options-enter-from,
.update-options-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

.about-links {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--text-secondary);
}

.about-links button,
.about-license summary {
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  padding: 6px 4px;
}

.about-links button {
  border: 0;
  background: transparent;
}

.about-links button:hover,
.about-license summary:hover {
  color: var(--primary-color);
  text-decoration: underline;
}

.about-license {
  width: min(100%, 520px);
  margin-top: 6px;
  color: var(--text-secondary);
  line-height: 1.65;
  font-size: 13px;
}

.about-license summary {
  width: fit-content;
  margin: auto;
}

.about-license pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
  user-select: text;
  margin: 0;
}
</style>
