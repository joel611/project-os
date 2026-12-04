<script setup lang="ts">
import { ICON } from "./chatIcons";

// `facts` are [label, value] pairs of the saved memory point. `draft` is the text as first
// written, and `sources` the chat messages it is hooked to, most relevant first.
defineProps<{
  title: string;
  facts: string[][];
  draft: string;
  sources: { sender: string; quote: string; tag: string }[];
  live: boolean;
}>();
</script>

<template>
  <div class="digest" :class="{ live }">
    <p class="title">
      <svg class="bulb" viewBox="0 0 24 24" aria-hidden="true"><path :d="ICON.idea" /></svg>
      {{ title }}
    </p>
    <p class="draft" aria-hidden="true">
      <span>{{ draft }}</span>
    </p>
    <dl>
      <div v-for="([label, value], i) in facts" :key="label" :style="{ '--i': i }">
        <dt>{{ label }}</dt>
        <dd>{{ value }}</dd>
      </div>
    </dl>
    <ul class="sources" aria-label="Linked messages">
      <li v-for="(s, i) in sources" :key="s.quote" :style="{ '--s': i }">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="ICON.link" /></svg>
        <span class="tag">{{ s.tag }}</span>
        <span class="quote">
          <strong>{{ s.sender }}:</strong> “{{ s.quote }}”
        </span>
      </li>
    </ul>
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
  gap: var(--space-xs);
  margin: 0;
  padding: var(--space-xs) var(--space-sm);
  background: var(--vp-c-brand-soft);
  font-size: 13px;
  font-weight: 600;
  color: var(--vp-c-brand-1);
}
svg {
  width: 15px;
  height: 15px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.draft {
  display: none;
  margin: 0;
  padding: var(--space-xs) var(--space-sm);
  border-bottom: 1.5px dashed var(--vp-c-brand-1);
  font-size: 13px;
  line-height: 1.5;
}
dl {
  margin: 0;
  padding: var(--space-xs) var(--space-sm) var(--space-xs);
  font-size: 13px;
  line-height: 1.5;
}
dl div {
  display: flex;
  gap: var(--space-sm);
  padding: var(--space-2xs) 0;
}
dt {
  width: 62px;
  flex: none;
  color: var(--vp-c-text-2);
}
dd {
  margin: 0;
}
.sources {
  list-style: none;
  margin: 0;
  padding: var(--space-3xs) var(--space-sm) var(--space-sm);
  font-size: 12px;
  line-height: 1.45;
}
.sources li {
  position: relative;
  display: flex;
  align-items: baseline;
  gap: var(--space-xs);
  margin-top: var(--space-2xs);
  padding: var(--space-2xs) var(--space-xs) var(--space-2xs) var(--space-sm);
  border: 1px solid var(--color-warning);
  border-radius: 6px;
  background: var(--vp-c-warning-soft);
}
.sources svg {
  width: 12px;
  height: 12px;
  align-self: center;
  color: var(--vp-c-warning-1);
}
.tag {
  flex: none;
  padding: 0 var(--space-xs);
  border-radius: 99px;
  background: var(--vp-c-warning-1);
  font-size: 12px;
  font-weight: 600;
  color: var(--vp-c-bg);
}
.quote {
  min-width: 0;
  color: var(--vp-c-text-1);
}

/* Live: a lightbulb lights, the text to save is written, hooks reach for the messages it
   came from, then the draft settles into the saved point. */
.live {
  animation: gather 0.7s cubic-bezier(0.16, 1, 0.3, 1) both;
}
.live .bulb {
  animation: light 1s ease-out 0.5s both;
}
.live .draft {
  display: block;
  overflow: hidden;
  animation: tuck 0.5s ease-in 4.6s forwards;
}
.live .draft span {
  display: block;
  animation: write 1.8s steps(34, end) 1.1s both;
}
.live .sources li {
  animation: hook 0.5s cubic-bezier(0.16, 1, 0.3, 1) calc(3.2s + var(--s) * 0.6s) both;
}
.live dl div {
  animation: file 0.4s ease-out calc(5s + var(--i) * 0.45s) both;
}
@keyframes gather {
  from {
    opacity: 0;
    transform: translateY(-36px) scale(1.04, 0.7);
    filter: blur(5px);
  }
}
@keyframes light {
  from {
    color: var(--vp-c-text-3);
    transform: scale(0.4);
  }
  40% {
    transform: scale(1.5);
    color: var(--vp-c-warning-1);
    filter: drop-shadow(0 0 6px var(--vp-c-warning-1));
  }
  to {
    transform: scale(1);
    color: var(--vp-c-warning-1);
    filter: drop-shadow(0 0 3px var(--vp-c-warning-1));
  }
}
@keyframes write {
  from {
    clip-path: inset(0 100% 0 0);
  }
  to {
    clip-path: inset(0 0 0 0);
  }
}
@keyframes tuck {
  to {
    max-height: 0;
    padding-block: 0;
    border-width: 0;
    opacity: 0;
  }
}
@keyframes hook {
  from {
    opacity: 0;
    transform: translateX(-28px);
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
  .live .bulb,
  .live .draft,
  .live .draft span,
  .live .sources li,
  .live dl div {
    animation: none;
  }
  .live .draft {
    display: none;
  }
}
</style>
