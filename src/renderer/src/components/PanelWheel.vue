<template>
  <main
    class="dial"
    :key="generation"
    @pointerdown.left="clickWheel"
    :class="{ preview: !!preview, light: settings.light, leaving }"
    aria-label="快捷轮盘"
    :style="{
      '--accent': settings.accent,
      opacity: settings.opacity / 100,
      '--icon': (100 * settings.iconSize) / (settings.diameter - 24) + '%',
      '--cancel': (200 * settings.deadZone) / (settings.diameter - 24) + '%'
    }"
  >
    <svg viewBox="0 0 280 280" aria-hidden="true">
      <g v-for="(_, i) in slots" :key="i" :transform="'rotate(' + i * 45 + ' 140 140)'">
        <path
          :class="{ lit: current === i && (preview || slots[i]) }"
          d="M89 14 A136 136 0 0 1 191 14 L162 85 A59 59 0 0 0 118 85Z"
        />
        <circle
          cx="140"
          cy="11"
          r="2.6"
          :fill="current === i && slots[i] ? '#fff' : 'transparent'"
        />
      </g>
    </svg>
    <button
      type="button"
      v-for="(item, i) in slots"
      :key="i"
      class="spoke"
      :data-wheel-slot="i"
      :aria-label="directions[i]"
      :title="item?.panelName || item?.name || '添加快捷方式'"
      :tabindex="preview ? 0 : -1"
      @click="emit('choose', i)"
      @contextmenu.prevent="emit('menu', i)"
      :class="{ chosen: current === i && item }"
      :style="{
        left: 50 + 34 * Math.sin((i * Math.PI) / 4) + '%',
        top: 50 - 34 * Math.cos((i * Math.PI) / 4) + '%'
      }"
    >
      <img
        draggable="false"
        v-if="(item?.panelIcon || item?.icon) && !failed.has(i)"
        :src="item.panelIcon || item.icon"
        @error="failed.add(i)"
      />
      <svg v-else-if="item?.isFolder" width="70%" viewBox="0 0 24 24">
        <path fill="#ffca55" d="M2 4h8l2 3h10v13H2z" />
      </svg>
      <span v-else-if="item">{{ (item.panelName || item.name || '·').slice(0, 2) }}</span>
      <span v-else-if="preview" class="plus">＋</span><i v-else />
    </button>
    <div v-if="current < 0 || preview" class="cancel-ring" />
    <div class="hub" aria-live="polite">
      <svg
        v-if="retained && selected && delay > 0"
        :key="current"
        class="dwell"
        viewBox="0 0 100 100"
        aria-hidden="true"
      >
        <circle
          cx="50"
          cy="50"
          r="48"
          pathLength="1"
          :style="{ animationDuration: delay + 'ms' }"
        />
      </svg>
      <strong>{{ current >= 0 && !settings.showName ? directions[current] : label }}</strong>
      <i v-if="current >= 0" class="guide" :style="{ rotate: current * 45 + 'deg' }" />
      <small v-if="!preview && selected?.isFolder">展开分组</small>
      <small v-else-if="!preview && current < 0 && (group || pageLabel)"
        >{{ pageLabel }} {{ group ? '点中心返回' : '滚轮翻页' }}</small
      >
      <small v-else>{{
        preview
          ? directions[current]
          : current >= 0 && !selected
            ? '未设置'
            : retained
              ? selected
                ? delay
                  ? '悬停或点击'
                  : '点击执行'
                : '移出关闭'
              : selected
                ? '松开执行'
                : keep
                  ? '松开保留'
                  : '松开取消'
      }}</small>
    </div>
  </main>
</template>
<script setup lang="ts">
import { defaults, type WheelSettings } from '../../../shared/wheelSettings'
import { ref, computed, watch } from 'vue'
const pageLabel = ref(''),
  group = ref('')
type Favorite = {
  isFolder?: boolean
  name: string
  panelName?: string
  panelIcon?: string
  icon?: string
}
const props = defineProps<{
  preview?: { slots: (Favorite | null)[]; selected: number; prefs: WheelSettings }
}>()
const emit = defineEmits<{ choose: [number]; menu: [number] }>()
const directions = ['上', '右上', '右', '右下', '下', '左下', '左', '左上']
const active = ref(-1)
const retained = ref(false),
  keep = ref(true)
const delay = ref(350)
let session = 0
/**
 * Only the live overlay accepts direct clicks. The host resolves the sector from coordinates.
 * @param event Primary pointer press inside the displayed wheel.
 * @returns Nothing.
 */
function clickWheel(event: PointerEvent) {
  if (props.preview || !retained.value || event.button !== 0) return
  event.preventDefault()
  window.ztools.wheelClick(
    session,
    event.clientX - window.innerWidth / 2,
    event.clientY - window.innerHeight / 2
  )
}
const generation = ref(0),
  leaving = ref(false)
const prefs = ref(defaults)
const settings = computed(() => props.preview?.prefs ?? prefs.value)
const current = computed(() => props.preview?.selected ?? active.value)
const failed = ref(new Set<number>())
const live = ref<(Favorite | null)[]>(Array(8).fill(null))
const slots = computed(() => props.preview?.slots ?? live.value)
watch(slots, () => failed.value.clear())
const selected = computed(() => slots.value[current.value])
const label = computed(
  () =>
    selected.value?.panelName ||
    selected.value?.name ||
    (current.value < 0 && group.value) ||
    (current.value >= 0 ? '空位' : slots.value.some(Boolean) ? '快捷轮盘' : '请先配置')
)
if (!props.preview)
  window.ztools.onSuperPanelData(
    (data: {
      prefs?: WheelSettings
      type: string
      page?: number
      total?: number
      group?: string
      commands?: any[]
      selected?: number
      id?: number
      keep?: boolean
      dwellMs?: number
    }) => {
      if (data.type === 'dismiss') {
        leaving.value = true
        return
      }
      if (data.type === 'retain') retained.value = true
      if (data.type === 'wheel' || data.type === 'page') {
        generation.value++
        leaving.value = false
        pageLabel.value =
          (data.total ?? 1) > 1 ? String((data.page ?? 0) + 1) + '/' + data.total : ''
        group.value = data.group || ''
        session = data.id ?? 0
        live.value = data.commands ?? []
      }
      if (data.type === 'wheel') {
        session = data.id ?? 0
        keep.value = data.keep !== false
        delay.value = data.dwellMs ?? 350
        retained.value = false
        failed.value.clear()
        prefs.value = data.prefs ?? defaults
        live.value = data.commands ?? []
      }
      active.value = data.selected ?? -1
    }
  )
</script>
<style scoped>
:global(html),
:global(body),
:global(#super-panel-app) {
  background: transparent !important;
}
.dial {
  position: absolute;
  inset: 12px;
  isolation: isolate;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 20%, #373e4cf7, #171a22f7 78%);
  box-shadow:
    0 3px 10px #0004,
    inset 0 0 0 1px #ffffff36;
  color: #f9fafb;
  user-select: none;
}
svg {
  display: block;
  width: 100%;
  height: 100%;
}
path {
  fill: #ffffff0d;
  stroke: #ffffff0a;
  transition: fill 65ms;
}
.lit {
  fill: var(--accent);
  stroke: #92c6ff;
}
.spoke,
.hub {
  display: grid;
  place-items: center;
  position: absolute;
  transform: translate(-50%, -50%);
}
.spoke {
  height: var(--icon);
  width: var(--icon);
  padding: 0;
  background: none;
  border: none;
  color: inherit;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  font-size: 13px;
  font-weight: 600;
  transition: transform 70ms;
}
.preview {
  inset: 4%;
  container-type: inline-size;
}
.preview .spoke {
  cursor: pointer;
  min-width: 12%;
  min-height: 12%;
}
.dwell {
  position: absolute;
  inset: 0;
  pointer-events: none;
  transform: rotate(-90deg);
}
.dwell circle {
  fill: none;
  stroke: #9ad4ff;
  stroke-width: 3;
  stroke-linecap: round;
  stroke-dasharray: 1;
  animation: fillDwell linear both;
}
@keyframes fillDwell {
  from {
    stroke-dashoffset: 1;
  }
  to {
    stroke-dashoffset: 0;
  }
}
.preview .spoke:hover,
.preview .spoke:focus-visible {
  outline: 2px solid #90bcff;
  outline-offset: 3px;
  border-radius: 25%;
}
.preview .hub strong {
  font-size: clamp(10px, 6cqw, 14px);
  line-height: 1.2;
}
.preview .hub small {
  font-size: 10px;
}
.plus {
  font-size: 21px;
  font-weight: 400;
}
.cancel-ring {
  position: absolute;
  left: 50%;
  top: 50%;
  width: var(--cancel);
  height: var(--cancel);
  border: 1px dashed #ffffff45;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  z-index: 1;
  pointer-events: none;
}
.chosen {
  transform: translate(-50%, -50%) scale(1.12);
}
img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  filter: drop-shadow(0 2px 3px #0003);
}
i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #ffffff40;
}
.hub {
  left: 50%;
  top: 50%;
  width: 40%;
  height: 40%;
  align-content: center;
  text-align: center;
  gap: 5px;
  border-radius: 50%;
  background: #151822a6;
  box-shadow: inset 0 0 0 1px #ffffff18;
}
strong {
  width: 87%;
  font-size: 14px;
  line-height: 19px;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
small {
  font-size: 11px;
  color: #b7c1d3;
}
.dial.light {
  background: radial-gradient(circle at 35% 20%, white, #dce3ef 78%);
  color: #182337;
}
.light .hub {
  background: #fffd;
}
.light small {
  color: #495366;
}
.light path:not(.lit) {
  fill: #2233440d;
  stroke: #22334420;
}
.guide {
  position: absolute;
  inset: -6px;
  pointer-events: none;
}
.guide::before {
  content: '';
  display: block;
  width: 12px;
  height: 6px;
  background: var(--accent);
  margin: auto;
  clip-path: polygon(50% 0, 100% 100%, 0 100%);
}
@media (prefers-reduced-motion: no-preference) {
  .dial:not(.preview) {
    animation: enter-dial 105ms ease-out;
  }
  .dial.leaving {
    animation: exit-dial 70ms ease-in forwards;
  }
}
/* A prewarmed transparent window may pause on frame zero. Keep every frame visible. */
@keyframes enter-dial {
  from {
    scale: 0.94;
  }
}
@keyframes exit-dial {
  to {
    scale: 0.97;
  }
}
</style>
