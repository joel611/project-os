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
      <span class="lights" aria-hidden="true"><i /><i /><i /></span>
      <span class="name">{{ agent }}{{ open ? "" : " · session closed" }}</span>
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
  border: 1px solid #343846;
  border-radius: 8px;
  background: #12141a;
  color: #d8dbe6;
  font-family: var(--vp-font-family-mono);
}
.bar {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  padding: 4px 6px 4px 12px;
  background: #1f222c;
  font-size: 12px;
}
.lights {
  display: flex;
  gap: 5px;
}
.lights i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #e5645a;
}
.lights i:nth-child(2) {
  background: #e0b040;
}
.lights i:nth-child(3) {
  background: #4cb86a;
}
.name {
  flex: 1;
  min-width: 0;
}
button {
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid #4a4f60;
  border-radius: 6px;
  font-size: 12px;
  color: #d8dbe6;
  cursor: pointer;
}
button:focus-visible {
  outline: 2px solid #8ea2ff;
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
  padding: 10px 12px 12px;
  font-size: 12px;
  line-height: 1.7;
}
p {
  margin: 0;
}
.prompt {
  display: flex;
  gap: 8px;
  color: #fff;
}
.out {
  margin-top: 4px;
  color: #9fd8b0;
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
