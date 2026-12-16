<template>
  <div
    ref="viewport"
    class="home-strip"
    :class="{ dragging }"
    @pointerdown="press"
    @pointermove="move"
    @pointerup="release"
    @lostpointercapture="cancelPointer"
    @pointercancel="cancelPointer"
    @click.capture="guardClick"
    @dragstart.prevent
    @contextmenu="stopMotion"
  >
    <AppList
      v-for="(row, index) in items"
      :key="index"
      :apps="row"
      :selected-index="index === selectedRow ? highlight : -1"
      :style="style"
      @select="$emit('select', $event)"
      @contextmenu="$emit('contextmenu', $event)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Command } from '../../stores/commandDataStore'
import AppList from './CommandList.vue'
import { HOME_COLUMNS, homeWindow } from './homeWindow'

const props = defineProps<{ apps: Command[]; rows: number; selectedIndex: number }>()
const emit = defineEmits<{
  select: [app: Command]
  contextmenu: [app: Command]
  offset: [firstColumn: number]
}>()
const viewport = ref<HTMLElement>()
const dragging = ref(false)
const position = ref(0)
const limit = computed(() => Math.max(0, Math.ceil(props.apps.length / props.rows) - HOME_COLUMNS))
const start = computed(() => Math.floor(position.value))
const fraction = computed(() => position.value - start.value)
const columns = computed(() => HOME_COLUMNS + (fraction.value > 0 ? 1 : 0))
const items = computed(() => homeWindow(props.apps, props.rows, start.value, columns.value))
const style = computed(() => ({
  '--strip-columns': columns.value,
  transform: 'translate3d(' + (-100 * fraction.value) / HOME_COLUMNS + '%,0,0)'
}))
// Follow the nine most visible columns without snapping the visual position.
const selectedRow = computed(() => Math.floor(props.selectedIndex / HOME_COLUMNS))
const highlight = computed(() => (props.selectedIndex % HOME_COLUMNS) + Math.round(fraction.value))
watch(
  () => Math.round(position.value),
  (first) => emit('offset', first),
  { flush: 'sync' }
)
watch(limit, (max) => {
  position.value = Math.min(position.value, max)
})

let pointer:
  | { id: number; startX: number; origin: number; lastX: number; time: number; pitch: number }
  | undefined
let suppressClick = false
let velocity = 0
let frame = 0

/**
 * Stop inertial movement at the current fractional position.
 * @returns No return value.
 */
function stopMotion(): void {
  cancelAnimationFrame(frame)
  velocity = 0
}

/**
 * Capture on the pressed tile so ordinary clicks still go to the tile.
 * @param event Primary mouse press inside the viewport.
 * @returns No return value.
 */
function press(event: PointerEvent): void {
  stopMotion()
  if (event.button !== 0 || !event.isPrimary || !viewport.value) return
  suppressClick = false
  const pitch = viewport.value.getBoundingClientRect().width / HOME_COLUMNS
  if (!pitch) return
  pointer = {
    id: event.pointerId,
    startX: event.clientX,
    origin: position.value,
    lastX: event.clientX,
    time: event.timeStamp,
    pitch
  }
  const tile = (event.target as Element).closest('.app-item') || viewport.value
  tile.setPointerCapture(event.pointerId)
}

/**
 * Track the mouse in pixels and transfer capture before virtualized tiles move away.
 * @param event Movement belonging to the pending or active drag.
 * @returns No return value.
 */
function move(event: PointerEvent): void {
  if (!pointer || event.pointerId !== pointer.id || !viewport.value) return
  const distance = pointer.startX - event.clientX
  if (!dragging.value) {
    if (Math.abs(distance) < 5) return
    viewport.value.setPointerCapture(event.pointerId)
    dragging.value = true
    suppressClick = true
  }
  const target = pointer.origin + distance / pointer.pitch
  position.value = Math.max(0, Math.min(limit.value, target))
  const elapsed = Math.max(8, event.timeStamp - pointer.time)
  velocity = (pointer.lastX - event.clientX) / elapsed
  pointer.lastX = event.clientX
  pointer.time = event.timeStamp
}

/**
 * Apply a short decaying coast to fast flicks only. A held drag stops exactly on release.
 * @param event End of the current primary drag.
 * @returns No return value.
 */
function release(event: PointerEvent): void {
  if (!pointer || event.pointerId !== pointer.id) return
  const { time, pitch } = pointer
  pointer = undefined
  const flick = dragging.value && event.timeStamp - time < 65 && Math.abs(velocity) > 0.55
  dragging.value = false
  if (!flick) return
  velocity = Math.max(-2.4, Math.min(2.4, velocity))
  let previous = performance.now()
  /**
   * Integrate velocity with a bounded frame interval to avoid jumps after a pause.
   * @param now Animation frame time in milliseconds.
   * @returns No return value.
   */
  const coast = (now: number): void => {
    const elapsed = Math.max(0, Math.min(40, now - previous))
    previous = now
    position.value = Math.max(
      0,
      Math.min(limit.value, position.value + (velocity * elapsed) / pitch)
    )
    velocity *= Math.exp(-elapsed / 100)
    if (Math.abs(velocity) > 0.02 && position.value > 0 && position.value < limit.value)
      frame = requestAnimationFrame(coast)
  }
  frame = requestAnimationFrame(coast)
}

/**
 * Ignore capture loss on the old tile when the viewport takes over.
 * @param event Pointer cancellation or capture loss.
 * @returns No return value.
 */
function cancelPointer(event: PointerEvent): void {
  if (pointer?.id !== event.pointerId) return
  if (event.type === 'lostpointercapture' && viewport.value?.hasPointerCapture(event.pointerId))
    return
  pointer = undefined
  dragging.value = false
  stopMotion()
}

/**
 * Suppress the browser click synthesized after a drag, but allow subsequent clicks.
 * @param event Click captured before the tile launch handler.
 * @returns No return value.
 */
function guardClick(event: MouseEvent): void {
  if (!suppressClick) return
  suppressClick = false
  event.stopPropagation()
  event.preventDefault()
}

onBeforeUnmount(stopMotion)
</script>

<style scoped>
.home-strip {
  margin: 0 12px;
  overflow: clip;
  touch-action: pan-y;
  user-select: none;
}
.home-strip :deep(.app-list) {
  padding: 0;
  overflow: visible;
}
.home-strip :deep(.app-grid) {
  grid-template-columns: repeat(var(--strip-columns), calc(100% / 9));
}
.home-strip.dragging,
.home-strip.dragging :deep(.app-item) {
  cursor: grabbing;
}
</style>
