<template>
  <section
    role="dialog"
    aria-label="快捷轮盘"
    class="wheel-editor"
    @keydown.stop
    @keydown.esc="emit('close')"
  >
    <header>
      <b>快捷轮盘</b><button @click="emit('close')">取消</button
      ><button class="save" :disabled="!ready" @click="save">保存</button>
    </header>
    <div class="positions">
      <p>长按中键滑向图标，松开执行。回到中心取消。</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <label v-for="(name, i) in directions" :key="name">
        <span>{{ name }}</span>
        <select v-model="indexes[i]" :aria-label="name">
          <option :value="-2">{{ slots[i]?.panelName || slots[i]?.name || '空位' }}（当前）</option>
          <option :value="-1">清空</option>
          <optgroup label="从超级面板添加">
            <option v-for="(opt, n) in choices" :key="n" :value="n">
              {{ opt.panelName || opt.name }}
            </option>
          </optgroup>
        </select>
      </label>
      <p>从超级面板或组内选择，保存后独立保留。Shift＋中键使用原生中键。</p>
    </div>
  </section>
</template>
<script setup lang="ts">
import { onMounted, ref } from 'vue'
const emit = defineEmits<{ close: [] }>()
const directions = ['↑ 上', '↗ 右上', '→ 右', '↘ 右下', '↓ 下', '↙ 左下', '← 左', '↖ 左上']
const indexes = ref<number[]>(Array(8).fill(-2))
type Pin = { name: string; panelName?: string }
const choices = ref<Pin[]>([])
const slots = ref<(Pin | null)[]>([])
const ready = ref(false)
const error = ref('')
onMounted(async () => {
  try {
    const data = await window.ztools.panelWheel()
    choices.value = data.choices
    slots.value = data.slots
    ready.value = true
  } catch {
    error.value = '读取失败，请重新打开轮盘设置'
  }
})
/**
 * Save all positions together, including explicit empty slots.
 * @returns Resolves after the manager accepts this selection.
 */
async function save() {
  ready.value = false
  try {
    if (await window.ztools.panelWheel([...indexes.value])) {
      emit('close')
      return
    }
  } catch {
    /* Keep unsaved choices visible for retry. */
  }
  error.value = '保存失败，请重新打开轮盘设置'
  ready.value = true
}
</script>
<style scoped>
.wheel-editor {
  position: fixed;
  inset: 0;
  z-index: 999;
  display: flex;
  flex-direction: column;
  background: var(--bg-color);
  color: var(--text-color);
  font-size: 13px;
}
header,
label {
  display: flex;
  align-items: center;
  gap: 8px;
}
header {
  padding: 9px 14px;
  border-bottom: 1px solid var(--divider-color);
  -webkit-app-region: no-drag;
}
b {
  flex: 1;
  font-size: 15px;
}
button,
select {
  border-radius: 7px;
  padding: 6px 10px;
  background: var(--control-bg);
  color: inherit;
  border: 1px solid var(--divider-color);
  cursor: pointer;
  font: inherit;
}
.save {
  background: #276ad6;
  color: white;
}
.positions {
  padding: 0 14px 10px;
  overflow: auto;
}
p {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 10px 0;
}
label {
  margin-bottom: 6px;
}
span {
  width: 56px;
}
select {
  min-width: 0;
  flex: 1;
  background: var(--bg-color);
}
</style>
