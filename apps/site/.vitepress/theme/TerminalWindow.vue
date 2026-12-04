<script setup lang="ts">
import { computed, ref, watch } from "vue";

const props = defineProps<{
  agent: string;
  prompt: string;
  lines: string[];
  live: boolean; // the session is running right now
}>();

const reopened = ref(false);
watch(
  () => props.live,
  () => (reopened.value = false),
);
const open = computed(() => props.live || reopened.value);
</script>

<template>
  <div class="term" :class="{ live, open }">
    <div class="bar">
      <span class="name">{{ agent }}{{ open ? "" : ", session closed" }}</span>
      <button v-if="!live" type="button" :aria-expanded="open" @click="reopened = !reopened">
        {{ open ? "Close" : "Open" }}
      </button>
    </div>
    <div class="fold">
      <div class="clip">
        <div class="screen">
          <p class="prompt">
            <span aria-hidden="true">&gt;</span>
            <span class="typed">{{ prompt }}</span>
          </p>
          <p v-for="(line, i) in lines" :key="line" class="out" :style="{ '--i': i }">{{ line }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* A terminal stays dark in both site themes. */
.term {
  overflow: hidden;
  border: 1px solid var(--color-graphite-glyph-1);
  border-radius: 8px;
  background: var(--color-graphite);
  color: var(--color-graphite-ink);
  font-family: var(--vp-font-family-mono);
}
.bar {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-height: 36px;
  padding: var(--space-2xs) var(--space-xs) var(--space-2xs) var(--space-sm);
  background: var(--color-graphite-2);
  font-size: 12px;
}
.name {
  flex: 1;
  min-width: 0;
}
button {
  min-height: 44px;
  padding: 0 var(--space-sm);
  border: 1px solid var(--color-graphite-glyph-2);
  border-radius: 6px;
  font-size: 12px;
  white-space: nowrap;
  color: var(--color-graphite-ink);
  cursor: pointer;
}
button:focus-visible {
  outline: 2px solid var(--color-accent-2);
  outline-offset: 1px;
}
.fold {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 0.45s cubic-bezier(0.16, 1, 0.3, 1);
}
.open .fold {
  grid-template-rows: 1fr;
}
.clip {
  min-height: 0;
  overflow: hidden;
  visibility: hidden;
  transition: visibility 0.45s;
}
.open .clip {
  visibility: visible;
}
.screen {
  padding: var(--space-sm) var(--space-sm) var(--space-sm);
  font-size: 12px;
  line-height: 1.7;
}
p {
  margin: 0;
}
.prompt {
  display: flex;
  gap: var(--space-xs);
  color: var(--color-graphite-ink);
}
.out {
  margin-top: var(--space-2xs);
  color: var(--color-accent-2);
}
/* The prompt is typed, then the agent's reply streams in line by line. */
.live .typed {
  animation: reveal 1.2s steps(30, end) 0.35s both;
}
.live .out {
  animation: appear 0.25s ease-out calc(1.9s + var(--i) * 0.6s) both;
}
@keyframes reveal {
  from {
    clip-path: inset(0 100% 0 0);
  }
  to {
    clip-path: inset(0);
  }
}
@keyframes appear {
  from {
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .live .typed,
  .live .out {
    animation: none;
  }
  .fold {
    transition: none;
  }
}
@media print {
  .fold {
    grid-template-rows: 1fr;
  }
  .clip {
    visibility: visible;
  }
  button {
    display: none;
  }
}
</style>
