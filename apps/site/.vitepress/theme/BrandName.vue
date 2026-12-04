<script setup lang="ts">
const LETTERS = [..."ProjectOS"];
</script>

<template>
  <span class="visually-hidden">ProjectOS</span>
  <span class="brand" aria-hidden="true"
    ><i v-for="(letter, n) in LETTERS" :key="n" :style="{ '--n': n }">{{ letter }}</i></span
  >
</template>

<style scoped>
.brand {
  white-space: nowrap;
}
/* ProjectOS stands out from the people: one solid rainbow colour per letter. */
i {
  display: inline-block;
  font-style: normal;
  color: var(--tint);
}
i:nth-child(1) {
  --tint: var(--rainbow-1);
}
i:nth-child(2) {
  --tint: var(--rainbow-2);
}
i:nth-child(3) {
  --tint: var(--rainbow-3);
}
i:nth-child(4) {
  --tint: var(--rainbow-4);
}
i:nth-child(5) {
  --tint: var(--rainbow-5);
}
i:nth-child(6) {
  --tint: var(--rainbow-6);
}
i:nth-child(7) {
  --tint: var(--rainbow-7);
}
i:nth-child(8) {
  --tint: var(--rainbow-8);
}
i:nth-child(9) {
  --tint: var(--rainbow-1);
}
</style>

<style>
/* The colours ripple across the name when its message lands during playback. */
.js li:not(.pending) .brand i {
  animation: ripple 0.5s var(--ease-out) calc(0.15s + var(--n) * 0.07s) 2 backwards;
}
@keyframes ripple {
  from {
    color: var(--color-ink);
  }
  50% {
    transform: translateY(-4px);
  }
}
@media (prefers-reduced-motion: reduce), print {
  .js li:not(.pending) .brand i {
    animation: none;
  }
}
</style>
