<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

// A still ASCII field on an 8 by 16 cell: sparse behind the headline, dense toward the
// system map, where messages resolve into tickets.
const RAMP = ".:-=+*#%";
const canvas = ref<HTMLCanvasElement | null>(null);
let resize: ResizeObserver | undefined;
let scheme: MutationObserver | undefined;

const draw = () => {
  const el = canvas.value;
  const ctx = el?.getContext("2d");
  if (!el || !ctx) return;
  const { width, height } = el.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  el.width = width * ratio;
  el.height = height * ratio;
  ctx.scale(ratio, ratio);
  const style = getComputedStyle(el);
  const tints = [1, 2, 3, 4].map((n) => style.getPropertyValue(`--color-glyph-${n}`));
  ctx.font = `12px ${style.getPropertyValue("--font-outlier")}`;
  ctx.textBaseline = "top";
  for (let y = 0; y * 16 < height; y++) {
    for (let x = 0; x * 8 < width; x++) {
      const u = (x * 8) / width;
      const v = (y * 16) / height;
      const wave = Math.sin(x / 11 + Math.sin(y / 3.1) * 2) + Math.sin(y / 2.3 - x / 17);
      const level = (wave / 2) * (0.2 + Math.max(u - 0.5, v - 0.7, 0) * 1.6);
      if (level < 0.12) continue;
      ctx.fillStyle = tints[Math.min(3, Math.floor(level * 5))]!;
      ctx.fillText(RAMP[Math.min(RAMP.length - 1, Math.floor(level * 10))]!, x * 8, y * 16);
    }
  }
};

onMounted(() => {
  resize = new ResizeObserver(draw);
  resize.observe(canvas.value!);
  scheme = new MutationObserver(draw);
  scheme.observe(document.documentElement, { attributeFilter: ["class"] });
  document.fonts.ready.then(draw);
});
onBeforeUnmount(() => {
  resize?.disconnect();
  scheme?.disconnect();
});
</script>

<template>
  <canvas ref="canvas" class="field" aria-hidden="true" />
</template>

<style scoped>
/* The dot grid on the same cell stands in without script. */
.field {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>
