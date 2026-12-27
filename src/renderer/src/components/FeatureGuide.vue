<template>
  <div
    role="note"
    v-if="visible"
    class="feature-guide"
    aria-label="功能提示"
    @pointerdown.stop
    @mousedown.prevent.stop
    @click.stop
  >
    <span>{{ tips[topic] }}</span>
    <button type="button" @click="close(false)">知道了</button>
    <button type="button" @click="close(true)">不再显示</button>
  </div>
</template>
<script setup lang="ts">
import { ref, nextTick } from 'vue'
import { tips, guideVisible, dismissGuide } from '@shared/featureGuide'
const props = defineProps<{ topic: keyof typeof tips }>()
const emit = defineEmits<{ (e: 'resize'): void }>()
const visible = ref(guideVisible(props.topic))
function close(permanent: boolean): void {
  if (permanent) dismissGuide(props.topic)
  visible.value = false
  void nextTick(() => emit('resize'))
}
</script>
<style scoped>
.feature-guide {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 12px;
  margin: 4px 10px;
  border-radius: 10px;
  background: color-mix(in srgb, currentColor 6%, transparent);
  font-size: 13px;
  line-height: 1.45;
}
.feature-guide span {
  flex: 1 1 160px;
}
.feature-guide button {
  font: inherit;
  color: inherit;
  border: 0;
  background: none;
  cursor: pointer;
  padding: 4px;
  white-space: nowrap;
}
.feature-guide button:first-of-type {
  color: light-dark(#165dbc, #8ac0ff);
}
.feature-guide button:hover {
  text-decoration: underline;
}
</style>
