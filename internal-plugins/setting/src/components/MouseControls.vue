<script setup lang="ts">
import { ref, onMounted, toRaw } from 'vue'
import { mousePrefs, voiceKey } from '@shared/mouseControls'
const prefs = ref(mousePrefs()),
  hold = ref(300),
  warnings = ref<string[]>([]),
  status = ref(''),
  ready = ref(false),
  busy = ref(false)
const blocked = ref<{ app: string; bundleId?: string; label?: string }[]>([]),
  entry = ref('')
/** Normalize a local executable name before appending to the shared exclusion list.
 * @returns Nothing.
 */
function add() {
  let app = entry.value.trim().split(/[\\/]/).pop() || ''
  if (!app || /[<>:"|?*]/.test(app)) {
    status.value = '请输入程序文件名，例如 blender.exe'
    return
  }
  if (!/\.exe$/i.test(app)) app += '.exe'
  if (!blocked.value.some((b) => b.app.toLowerCase() === app.toLowerCase()))
    blocked.value.push({ app })
  entry.value = ''
}
/** Read or commit via the privileged host. Never persist another page's unsaved UI state.
 * @param save Write only on an explicit click.
 * @returns Completion of the host readback.
 */
async function sync(save = false) {
  if (busy.value) return
  if (save && !voiceKey(prefs.value.voice)) {
    status.value = '语音快捷键需要至少两个修饰键和一个大写字母，例如 Ctrl+Win+A'
    return
  }
  busy.value = true
  try {
    const data = await window.ztools.internal.mouseControls(
      save
        ? {
            save,
            holdMs: hold.value,
            mouse: { ...prefs.value },
            blocked: blocked.value.map((b) => ({ ...toRaw(b) }))
          }
        : undefined
    )
    prefs.value = data.mouse
    hold.value = data.holdMs
    warnings.value = data.warnings
    blocked.value = data.blocked
    ready.value = true
    status.value = save ? '已保存，下次按键生效。' : ''
  } catch {
    status.value = '操作失败，请重新打开鼠标操作。'
  } finally {
    busy.value = false
  }
}
/** Reset only the unsaved controls, preserving exclusions.
 * @returns Nothing.
 */
function reset() {
  prefs.value = mousePrefs()
  hold.value = 300
}
onMounted(() => sync())
</script>
<template>
  <div class="input-settings">
    <header>
      <h2>鼠标操作</h2>
      <button class="primary" :disabled="!ready || busy" @click="sync(true)">保存</button>
    </header>
    <p role="status">{{ status }}</p>
    <section v-if="ready">
      <h3>前进键</h3>
      <label
        >短按 / 长按<select v-model="prefs.swap">
          <option :value="false">复制 / 粘贴</option>
          <option :value="true">粘贴 / 复制</option>
        </select></label
      >
      <label
        >长按时间<input
          v-model.number="prefs.copyMs"
          type="range"
          min="150"
          max="1000"
          step="10"
        /><output>{{ prefs.copyMs }} ms</output></label
      >
      <h3>中键</h3>
      <label
        >短按<select v-model="prefs.tapVoice">
          <option :value="true">语音搜索</option>
          <option :value="false">原生中键</option>
        </select></label
      >
      <label v-if="prefs.tapVoice"
        >语音快捷键<input v-model.trim="prefs.voice" maxlength="40" placeholder="Ctrl+Win+A"
      /></label>
      <p v-if="prefs.tapVoice">
        请与微信输入法中的语音快捷键保持一致。Shift + 中键始终保留原生操作。
      </p>
      <label
        >长按<select v-model="prefs.holdWheel">
          <option :value="true">快捷轮盘</option>
          <option :value="false">原生中键</option>
        </select></label
      >
      <label
        >长按时间<input v-model.number="hold" type="range" min="150" max="800" step="10" /><output
          >{{ hold }} ms</output
        ></label
      >
      <template v-if="prefs.holdWheel">
        <label>在中心松开后保留轮盘<input type="checkbox" v-model="prefs.retain" /></label>
        <label
          >悬停自动执行<input
            type="checkbox"
            :checked="!!prefs.dwellMs"
            @change="prefs.dwellMs = prefs.dwellMs ? 0 : 350"
        /></label>
        <label v-if="prefs.dwellMs"
          >悬停时间<input
            v-model.number="prefs.dwellMs"
            type="range"
            min="150"
            max="1500"
            step="10"
          /><output>{{ prefs.dwellMs }} ms</output></label
        >
      </template>
      <h3>排除应用</h3>
      <p>与超级面板共用。所列程序保留原生中键和右键。</p>
      <div>
        <input placeholder="例如 blender.exe" v-model="entry" @keydown.enter.prevent="add" /><button
          @click="add"
        >
          添加
        </button>
      </div>
      <button v-for="(b, i) in blocked" :key="b.app" @click="blocked.splice(i, 1)">
        {{ b.label || b.app }} ×
      </button>
      <h3>快捷键冲突检查</h3>
      <p v-for="warning in warnings" :key="warning" class="warning">{{ warning }}</p>
      <p v-if="!warnings.length">没有发现已保存的 ZTools 快捷键冲突。</p>
      <p>
        检查唤醒、翻译、文件搜索、全局和应用内指令、超级面板、轮盘与助手。其他软件在系统里注册的按键不在检查范围内。
      </p>
      <button @click="reset">恢复按键默认值</button>
    </section>
  </div>
</template>
<style scoped>
.input-settings {
  max-width: 780px;
  height: 100%;
  overflow: auto;
  box-sizing: border-box;
  padding: 0 24px 36px;
  margin: auto;
  font-size: 14px;
}
header,
label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
h2 {
  font-size: 18px;
}
h3 {
  font-size: 14px;
  margin: 20px 0 8px;
  border-bottom: 1px solid #8883;
  padding-bottom: 8px;
}
label {
  min-height: 40px;
}
p {
  opacity: 0.78;
  font-size: 12px;
  line-height: 1.6;
}
input[type='range'] {
  margin-left: auto;
  width: 40%;
}
output {
  min-width: 60px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
button,
input:not([type]),
select {
  background: #8881;
  border: 1px solid #8884;
  border-radius: 7px;
  padding: 6px 10px;
  color: inherit;
}
option {
  color: CanvasText;
  background: Canvas;
}
button {
  cursor: pointer;
  margin: 4px;
}
.primary {
  background: #2565cf;
  color: white;
  border: 0;
  padding: 7px 20px;
}
.warning {
  color: #ce7300;
  opacity: 1;
}
</style>
