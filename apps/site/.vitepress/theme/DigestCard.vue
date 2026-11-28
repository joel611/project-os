<script setup lang="ts">
import { ICON } from "./chatIcons";

// `facts` are [label, value] pairs of the saved memory point.
defineProps<{ title: string; facts: string[][]; live: boolean }>();
</script>

<template>
  <div class="digest" :class="{ live }">
    <p class="title">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="ICON.memory" /></svg>
      {{ title }}
    </p>
    <dl>
      <div v-for="([label, value], i) in facts" :key="label" :style="{ '--i': i }">
        <dt>{{ label }}</dt>
        <dd>{{ value }}</dd>
      </div>
    </dl>
  </div>
</template>

<style scoped>
.digest {
  overflow: hidden;
  border: 1.5px solid var(--vp-c-brand-1);
  border-radius: 8px;
  background: var(--vp-c-bg-elv);
}
.title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 8px 12px;
  background: var(--vp-c-brand-soft);
  font-size: 13px;
  font-weight: 700;
  color: var(--vp-c-brand-1);
}
svg {
  width: 15px;
  height: 15px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linejoin: round;
}
dl {
  margin: 0;
  padding: 6px 12px 10px;
  font-size: 13px;
  line-height: 1.5;
}
dl div {
  display: flex;
  gap: 10px;
  padding: 3px 0;
}
dt {
  width: 62px;
  flex: none;
  color: var(--vp-c-text-2);
}
dd {
  margin: 0;
}
/* The discussion is condensed into the memory point, one fact at a time. */
.live {
  animation: gather 0.7s cubic-bezier(0.16, 1, 0.3, 1) both;
}
.live dl div {
  animation: file 0.4s ease-out calc(0.8s + var(--i) * 0.45s) both;
}
@keyframes gather {
  from {
    opacity: 0;
    transform: translateY(-36px) scale(1.04, 0.7);
    filter: blur(5px);
  }
}
@keyframes file {
  from {
    opacity: 0;
    transform: translateY(-8px);
  }
}
@media (prefers-reduced-motion: reduce), print {
  .live,
  .live dl div {
    animation: none;
  }
}
</style>
