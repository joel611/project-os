<script setup lang="ts">
import { withBase } from "vitepress";
</script>

<template>
  <section class="cta-band">
    <h2>Ready to clear your team's questions?</h2>
    <p>Connect a channel, add a worker, and the first ticket clears itself.</p>
    <a class="cta-button" :href="withBase('/guide/quick-start')">Get started</a>
  </section>
</template>

<style scoped>
.cta-band {
  max-width: 1152px;
  margin: 48px auto 0;
  padding: 48px 24px;
  text-align: center;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
}
.cta-band h2 {
  margin: 0;
  border: 0;
  padding: 0;
  font-size: 24px;
  line-height: 32px;
}
.cta-band p {
  margin: 8px 0 24px;
  color: var(--vp-c-text-2);
}
.cta-button {
  display: inline-block;
  padding: 0 24px;
  line-height: 40px;
  border-radius: 20px;
  font-weight: 600;
  color: var(--vp-button-brand-text);
  background: var(--vp-button-brand-bg);
  text-decoration: none;
  transition: background-color 0.25s;
}
.cta-button:hover {
  background: var(--vp-button-brand-hover-bg);
}
@media (max-width: 767px) {
  .cta-band {
    margin: 32px 16px 0;
    padding: 32px 16px;
  }
}
</style>
