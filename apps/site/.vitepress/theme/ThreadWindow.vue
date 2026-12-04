<script setup lang="ts">
defineProps<{ title: string; lines: string[]; live: boolean }>();
</script>

<template>
  <div class="thread" :class="{ live }">
    <p class="title">{{ title }}</p>
    <div class="viewport">
      <ul>
        <li v-for="line in lines" :key="line"><i aria-hidden="true" />{{ line }}</li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.thread {
  overflow: hidden;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-elv);
}
.title {
  margin: 0;
  padding: var(--space-xs) var(--space-sm);
  border-bottom: 1px solid var(--vp-c-divider);
  font-size: 12px;
  font-weight: 600;
}
.viewport {
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  height: 82px;
  overflow: hidden;
  mask-image: linear-gradient(transparent, var(--color-ink) 45%);
}
ul {
  flex: none;
  margin: 0;
  padding: var(--space-2xs) var(--space-sm) var(--space-xs);
  list-style: none;
}
li {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  font-size: 12px;
  line-height: 24px;
  white-space: nowrap;
  color: var(--vp-c-text-2);
}
i {
  width: 14px;
  height: 14px;
  flex: none;
  border-radius: 50%;
  background: var(--vp-c-default-soft);
}
/* Message after message scrolls past. */
.live ul {
  animation: scroll 2s cubic-bezier(0.45, 0, 0.25, 1) both;
}
@keyframes scroll {
  from {
    transform: translateY(calc(100% - 82px));
  }
}
@media (prefers-reduced-motion: reduce), print {
  .live ul {
    animation: none;
  }
}
</style>
