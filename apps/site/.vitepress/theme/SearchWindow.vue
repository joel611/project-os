<script setup lang="ts">
import { ICON } from "./chatIcons";

const props = defineProps<{ query: string; matches: string[]; live: boolean }>();

// Splits a match around the keyword so it can be highlighted.
const parts = (text: string) => {
  const at = text.toLowerCase().indexOf(props.query.toLowerCase());
  if (at < 0) return [text, "", ""];
  const end = at + props.query.length;
  return [text.slice(0, at), text.slice(at, end), text.slice(end)];
};
</script>

<template>
  <div class="search" :class="{ live }">
    <div class="field">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="ICON.search" /></svg>
      <span class="query" :style="{ '--chars': query.length }">{{ query }}</span>
    </div>
    <p class="count">{{ matches.length }} {{ matches.length === 1 ? "match" : "matches" }}</p>
    <ul>
      <li v-for="(match, i) in matches" :key="match" :style="{ '--i': i }">
        {{ parts(match)[0] }}<mark>{{ parts(match)[1] }}</mark
        >{{ parts(match)[2] }}
      </li>
    </ul>
  </div>
</template>

<style scoped>
.search {
  padding: var(--space-sm);
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-elv);
}
.field {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  padding: var(--space-xs) var(--space-sm);
  border: 1.5px solid var(--who);
  border-radius: 6px;
  font: 13px var(--vp-font-family-mono);
}
svg {
  width: 15px;
  height: 15px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}
.query {
  overflow: hidden;
  width: calc(var(--chars) * 1ch + 2px);
  white-space: nowrap;
  border-right: 2px solid transparent;
}
.count {
  margin: var(--space-xs) var(--space-3xs) var(--space-2xs);
  font-size: 12px;
  color: var(--vp-c-text-2);
}
ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  padding: var(--space-2xs) var(--space-xs);
  border-top: 1px solid var(--vp-c-divider);
  font-size: 13px;
  line-height: 1.5;
}
mark {
  border-radius: 3px;
  background: var(--vp-c-yellow-soft);
  color: inherit;
  font-weight: 600;
}
/* The keyword is typed, then the matches come back. */
.live .query {
  border-right-color: var(--vp-c-text-1);
  animation: typing 1s steps(var(--chars), end) both;
}
.live .count {
  animation: appear 0.3s ease-out 1.15s both;
}
.live li {
  animation: appear 0.35s ease-out calc(1.35s + var(--i) * 0.22s) both;
}
@keyframes typing {
  from {
    clip-path: inset(0 100% 0 0);
  }
}
@keyframes appear {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
}
@media (prefers-reduced-motion: reduce), print {
  .live .query,
  .live .count,
  .live li {
    animation: none;
  }
}
</style>
