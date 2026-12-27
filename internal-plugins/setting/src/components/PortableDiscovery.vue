<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
type Draft = {
  enabled: boolean
  roots: string[]
  launchers: boolean
  hideTools: boolean
  appearance: Record<string, { name?: string; icon?: string }>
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
    config.value = { ...state.options, appearance: state.options.appearance || {} }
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
/**
 * Downsample a local raster icon before persisting the settings draft.
 * @param file Approved app.
 * @param event Local file picker change.
 * @returns Resolves after updating the draft.
 */
async function setIcon(file: string, event: Event) {
  const input = event.target as HTMLInputElement
  const blob = input.files?.[0]
  input.value = ''
  const draft = config.value
  if (!blob || !draft) return
  try {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(blob.type) || blob.size > 5242880)
      throw Error()
    const image = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 96
    const k = 96 / Math.max(image.width, image.height)
    canvas
      .getContext('2d')!
      .drawImage(
        image,
        (96 - image.width * k) / 2,
        (96 - image.height * k) / 2,
        image.width * k,
        image.height * k
      )
    image.close()
    ;(draft.appearance[file] ??= {}).icon = canvas.toDataURL()
  } catch {
    notice.value = '请选择 5 MB 以内的 PNG、JPEG 或 WebP 图片'
  }
}
const emit = defineEmits<{ paths: [paths: string[]] }>()
type AppRow = {
  name: string
  path: string
  target: string
  duplicate: boolean
  broken: boolean
  hidden: boolean
  filtered: boolean
}
const apps = ref<AppRow[]>([]),
  checked = ref<string[]>([]),
  pending = ref<string[]>([])
const tab = ref<'all' | 'duplicate' | 'broken' | 'filtered'>('all'),
  keyword = ref(''),
  message = ref('')
const password = ref(''),
  archiveStatus = ref('')
const matches = computed(() =>
  apps.value.filter(
    (x) =>
      (tab.value === 'all' || x[tab.value]) &&
      [x.name, x.path, x.target]
        .join(' ')
        .toLowerCase()
        .includes(keyword.value.trim().toLowerCase())
  )
)
const candidates = computed(() =>
  choices.value.filter((x) => (x.name + x.path).toLowerCase().includes(filter.value.toLowerCase()))
)
watch([tab, keyword], () => (checked.value = []))
watch([filter, choices], () => (pending.value = []))
/**
 * Load only when the user opens the inventory, not during startup or ordinary search.
 * @returns Resolves once the index table is ready.
 */
async function inspect() {
  checked.value = []
  message.value = '正在核对…'
  try {
    apps.value = await window.ztools.internal.portableDiscovery('inventory')
    message.value = '失效检查限 C、D 盘本地程序和快捷方式。同名可能是不同版本，请核对路径。'
  } catch {
    message.value = '暂时无法读取应用列表'
  }
}
/**
 * Merge with current exclusions to avoid overwriting changes made outside this page.
 * @param hide Hide selected entries, or remove their exact path exclusions.
 * @returns Resolves after the search renderer has been notified.
 */
async function visibility(hide: boolean) {
  busy.value = true
  try {
    const data = await window.ztools.internal.dbGet('settings-general')
    const existing = data?.searchSources || {}
    const paths: string[] = existing.hiddenApplicationPaths || []
    const selected = apps.value.filter((a) => checked.value.includes(a.path))
    const keys = new Set(selected.flatMap((a) => [a.path, a.target]).map(key))
    const next = hide
      ? [...new Set([...paths, ...checked.value])]
      : paths.filter((x) => !keys.has(key(x)))
    if (next.length > 1000) {
      message.value = '已达 1000 条路径上限，请先减少隐藏项'
      return false
    }
    await window.ztools.internal.updateSearchSources({ ...existing, hiddenApplicationPaths: next })
    emit('paths', next)
    await inspect()
    if (!hide) message.value = '已恢复路径。按名称排除的应用还需在搜索范围中移除相应名称。'
    return true
  } catch {
    message.value = '无法更新，请刷新后重试'
    return false
  } finally {
    busy.value = false
  }
}
const repair = async (row: AppRow, remove = false) => {
  if (busy.value) return
  busy.value = true
  try {
    const result = remove
      ? null
      : await window.ztools.internal.portableDiscovery('choose-executable')
    if (!remove && !result) return
    if (result && !['已添加为应用', '已在应用列表中'].includes(result.status)) {
      message.value = result.status
      return
    }
    const state = await window.ztools.internal.portableDiscovery()
    const draft = state.options
    const old = draft.accepted.find((p: string) => key(p) === key(row.path))
    if (old) {
      draft.accepted = draft.accepted.filter((p: string) => p !== old)
      if (result?.status === '已添加为应用' && draft.appearance?.[old])
        draft.appearance[result.file] = draft.appearance[old]
      if (draft.appearance) delete draft.appearance[old]
      await window.ztools.internal.portableDiscovery(draft)
    }
    checked.value = [row.path]
    if (!(await visibility(true))) return
    await load()
    await inspect()
    message.value = remove ? '已移除失效入口，磁盘文件未变动' : '已关联到 ' + result.file
  } catch {
    message.value = '未能完成修复，请刷新核对'
  } finally {
    busy.value = false
  }
}
const key = (path: string) => path.replaceAll('\\', '/').toLowerCase()
/**
 * Stage a batch using the same rules as individual decisions.
 * @param accept Add to search rather than ignore.
 * @returns Nothing.
 */
function batch(accept: boolean) {
  for (const row of candidates.value.filter((x) => pending.value.includes(x.path)))
    review(row, accept)
  pending.value = []
}
/**
 * Hand off the local archive to the main process without retaining a passphrase.
 * @param action Selected operation.
 * @returns Resolves with the inline operation status.
 */
async function archive(action: string) {
  busy.value = true
  archiveStatus.value = ''
  try {
    archiveStatus.value = await window.ztools.internal.portableDiscovery({
      action,
      password: password.value
    })
  } catch {
    archiveStatus.value = '操作未完成'
  } finally {
    password.value = ''
    busy.value = false
  }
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
    <details @toggle="($event.target as HTMLDetailsElement).open && inspect()">
      <summary>应用索引管理</summary>
      <div class="toggles">
        <select v-model="tab" aria-label="索引分类">
          <option value="all">已收录 · {{ apps.length }}</option>
          <option value="duplicate">疑似重复 · {{ apps.filter((x) => x.duplicate).length }}</option>
          <option value="broken">可能失效 · {{ apps.filter((x) => x.broken).length }}</option>
          <option value="filtered">已隐藏 · {{ apps.filter((x) => x.filtered).length }}</option>
        </select>
        <input v-model="keyword" type="search" placeholder="名称或路径" />
        <button @click="inspect">刷新</button>
      </div>
      <small role="status">{{ message }}</small>
      <div class="list">
        <label class="line" v-for="row in matches" :key="row.path">
          <input v-model="checked" type="checkbox" :value="row.path" />
          <span
            >{{ row.name }} {{ row.filtered ? ' · 已隐藏' : ''
            }}{{ row.broken ? ' · 可能失效' : '' }} <small>{{ row.path }}</small
            ><small v-if="row.path !== row.target">目标 {{ row.target }}</small>
          </span>
          <template v-if="row.broken && !row.hidden"
            ><button :disabled="busy" @click.prevent="repair(row)">重新定位</button
            ><button :disabled="busy" @click.prevent="repair(row, true)">移除入口</button></template
          >
        </label>
        <p v-if="!matches.length">没有符合条件的应用</p>
      </div>
      <div class="toggles">
        <span>已选 {{ checked.length }}</span>
        <button :disabled="busy || !checked.length" @click="visibility(true)">隐藏所选</button>
        <button :disabled="busy || !checked.length" @click="visibility(false)">恢复所选路径</button>
      </div>
    </details>
    <details>
      <summary>配置备份与恢复</summary>
      <p>
        包含超级面板、轮盘、快捷键、应用发现、搜索及排除设置。不含服务密钥和使用历史。快捷方式可能包含私人路径，请妥善保管。密码遗失无法恢复。
      </p>
      <div class="toggles">
        <input
          v-model="password"
          type="password"
          autocomplete="new-password"
          placeholder="备份密码，至少 8 位"
          maxlength="256"
        />
        <button :disabled="busy || password.length < 8" @click="archive('export-settings')">
          加密导出
        </button>
        <button :disabled="busy || password.length < 8" @click="archive('restore-settings')">
          从文件恢复
        </button>
      </div>
      <small role="status">{{ archiveStatus }}</small>
    </details>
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
          <div class="toggles">
            <button :disabled="!pending.length" @click="batch(true)">加入所选</button
            ><button :disabled="!pending.length" @click="batch(false)">忽略所选</button>
          </div>
          <div v-for="item in candidates" :key="item.path" class="line">
            <input v-model="pending" type="checkbox" :value="item.path" />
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
          <template v-if="k === 'accepted' && /\.exe$/i.test(file)">
            <img
              v-if="config.appearance[file]?.icon"
              :src="config.appearance[file].icon"
              width="26"
              height="26"
            />
            <input
              :value="config.appearance[file]?.name"
              maxlength="64"
              placeholder="自定义名称"
              @input="
                (config.appearance[file] ??= {}).name = ($event.target as HTMLInputElement).value
              "
            />
            <label style="cursor: pointer"
              >选图标<input
                hidden
                type="file"
                accept="image/png,image/jpeg,image/webp"
                @change="setIcon(file, $event)"
            /></label>
            <button
              v-if="config.appearance[file]?.icon"
              @click="delete config.appearance[file].icon"
            >
              还原图标
            </button>
          </template>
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
input[type='password'],
select,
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
