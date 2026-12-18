<template>
  <main class="dial" aria-label="快捷轮盘">
    <svg viewBox="0 0 280 280" aria-hidden="true">
      <g v-for="(_, i) in slots" :key="i" :transform="'rotate(' + i * 45 + ' 140 140)'">
        <path
          :class="{ lit: current === i && slots[i] }"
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
    <div
      v-for="(item, i) in slots"
      :key="i"
      class="spoke"
      :class="{ chosen: current === i && item }"
      :style="{
        left: 50 + 34 * Math.sin((i * Math.PI) / 4) + '%',
        top: 50 - 34 * Math.cos((i * Math.PI) / 4) + '%'
      }"
    >
      <img
        v-if="(item?.panelIcon || item?.icon) && !failed.has(i)"
        :src="item.panelIcon || item.icon"
        @error="failed.add(i)"
      />
      <span v-else-if="item">{{ (item.panelName || item.name || '·').slice(0, 2) }}</span>
      <i v-else />
    </div>
    <div class="hub" aria-live="polite">
      <strong>{{ label }}</strong>
      <small>{{ selected ? '松开执行' : current >= 0 ? '未设置' : '松开取消' }}</small>
    </div>
  </main>
</template>
<script setup lang="ts">
import { ref, computed } from 'vue'
type Favorite = { name: string; panelName?: string; panelIcon?: string; icon?: string }
const current = ref(-1)
const failed = ref(new Set<number>())
const slots = ref<(Favorite | null)[]>(Array(8).fill(null))
const selected = computed(() => slots.value[current.value])
const label = computed(
  () =>
    selected.value?.panelName ||
    selected.value?.name ||
    (current.value >= 0 ? '空位' : slots.value.some(Boolean) ? '快捷轮盘' : '请先配置')
)
window.ztools.onSuperPanelData((data: { type: string; commands?: any[]; selected?: number }) => {
  if (data.type === 'wheel') {
    failed.value.clear()
    slots.value = data.commands ?? []
  }
  current.value = data.selected ?? -1
})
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
  fill: #397de4;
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
  height: 14%;
  width: 14%;
  font-size: 13px;
  font-weight: 600;
  transition: transform 70ms;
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
</style>
