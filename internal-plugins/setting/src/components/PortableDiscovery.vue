<script setup lang="ts">
import { onMounted, ref } from 'vue'
type Draft = {
  enabled: boolean
  roots: string[]
  launchers: boolean
  hideTools: boolean
  accepted: string[]
  ignored: string[]
}
type Row = { path: string; name: string; reason: string }
const config = ref<Draft>()
const choices = ref<Row[]>([])
const notice = ref('')
const busy = ref(false)
const active = ref(true)
const filter = ref('')
const windows = window.ztools.isWindows?.()
/**
 * Read current choices or apply the complete discovery draft in one operation.
 * @param save Whether to rescan configured directories.
 * @returns Completes after the privileged settings operation.
 */
async function load(save = false): Promise<void> {
  if (!windows || busy.value) return
  busy.value = true
  try {
    const state = await window.ztools.internal.portableDiscovery(
      save ? JSON.parse(JSON.stringify(config.value)) : undefined
    )
    config.value = state.options
    choices.value = state.choices
    active.value = state.active
    notice.value = !state.active
      ? '请先启用本地应用搜索'
      : state.failed
        ? '扫描或监听未完成，请重新扫描'
        : state.issues.length
          ? '目录暂不可用：' + state.issues.join('、')
          : state.busy
            ? '扫描中，请稍后刷新'
            : !state.options.enabled
              ? '已关闭自动发现'
              : state.checked
                ? '上次扫描 ' + new Date(state.checked).toLocaleString()
                : '待首次扫描'
  } catch {
    notice.value = '暂时无法读取，请稍后刷新'
  } finally {
    busy.value = false
  }
}
/**
 * Choose a directory without accepting arbitrary commands from the renderer.
 * @returns Resolves after closing the folder picker.
 */
async function choose(): Promise<void> {
  const folder = await window.ztools.internal.portableDiscovery('choose')
  if (!folder || !config.value) return
  if (!/^[a-z]:\\.+/i.test(folder)) {
    notice.value = '请选择本地磁盘中的应用子目录'
    return
  }
  if (!config.value.roots.some((x) => x.toLowerCase() === folder.toLowerCase()))
    config.value.roots.push(folder)
}
/**
 * Stage a candidate decision until Save is pressed.
 * @param row Detected program or launcher.
 * @param allow Whether to surface the route in application search.
 * @returns No value.
 */
function review(row: Row, allow: boolean): void {
  if (!config.value) return
  const list = allow ? config.value.accepted : config.value.ignored
  if (!list.includes(row.path)) list.push(row.path)
  choices.value = choices.value.filter((x) => x.path !== row.path)
  notice.value = '点击下方保存后生效'
}
onMounted(() => load())
</script>
<template>
  <section v-if="config" class="discover" data-setting="portable-discovery">
    <div class="line">
      <h3>应用自动发现</h3>
      <label><input v-model="config.enabled" type="checkbox" />启用</label>
    </div>
    <p>只检查指定的本地应用目录。首次发现的旧程序不会排到「最新安装」前面。</p>
    <template v-if="config.enabled">
      <div v-for="(folder, i) in config.roots" :key="folder" class="line">
        <span>{{ folder }}</span
        ><button @click="config.roots.splice(i, 1)">移除</button>
      </div>
      <button :disabled="config.roots.length >= 16" @click="choose">＋ 添加目录</button>
      <div class="toggles">
        <label><input type="checkbox" v-model="config.launchers" />识别应用启动器</label>
        <label><input type="checkbox" v-model="config.hideTools" />隐藏附属工具</label>
      </div>
      <details>
        <summary>待确认 · {{ choices.length }}</summary>
        <p>请核对来源和路径，尤其是脚本及快捷方式。添加不会立即运行。</p>
        <input type="search" v-model="filter" placeholder="筛选名称或路径" />
        <div class="list">
          <div
            v-for="item in choices.filter((c) =>
              (c.name + c.path).toLowerCase().includes(filter.toLowerCase())
            )"
            :key="item.path"
            class="line"
          >
            <span
              >{{ item.name }} · {{ item.reason }}<small>{{ item.path }}</small></span
            >
            <button @click="review(item, true)">加入搜索</button
            ><button @click="review(item, false)">忽略</button>
          </div>
        </div>
      </details>
      <details v-for="k in ['accepted', 'ignored'] as const" :key="k">
        <summary>{{ k === 'accepted' ? '已加入' : '已忽略' }} · {{ config[k].length }}</summary>
        <div v-for="(file, i) in config[k]" :key="file" class="line">
          <span>{{ file }}</span
          ><button @click="config[k].splice(i, 1)">恢复自动判断</button>
        </div>
      </details>
    </template>
    <div class="line">
      <button class="save" :disabled="!active || busy" @click="load(true)">
        {{ busy ? '处理中…' : '保存并立即扫描' }}</button
      ><button :disabled="busy" @click="load()">刷新列表</button
      ><small role="status">{{ notice }}</small>
    </div>
  </section>
</template>
<style scoped>
.discover {
  margin: 16px 0;
  padding: 20px;
  border: 1px solid var(--border-color, #8884);
  border-radius: 12px;
  line-height: 1.6;
  font-size: 14px;
}
.line,
.toggles {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 5px 0;
}
.line span {
  flex: 1;
  overflow-wrap: anywhere;
}
.line h3 {
  margin: 0 auto 0 0;
  font-size: 16px;
}
.toggles {
  flex-wrap: wrap;
  margin: 10px 0;
}
button,
input[type='search'] {
  border: 1px solid #8884;
  background: transparent;
  color: inherit;
  border-radius: 6px;
  padding: 5px 10px;
  flex-shrink: 0;
}
button,
summary {
  cursor: pointer;
}
button:hover {
  background: #8882;
}
button:disabled {
  opacity: 0.5;
}
details {
  border-top: 1px solid #8883;
  padding: 9px 0;
}
p,
small {
  opacity: 0.72;
  font-size: 12px;
  display: block;
}
.save {
  background: var(--primary-color, #2766be);
  color: white;
}
.save:hover {
  background: #285899;
}
.list {
  max-height: 300px;
  overflow: auto;
}
</style>
