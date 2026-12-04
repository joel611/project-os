<script setup lang="ts">
import { withBase } from "vitepress";
</script>

<template>
  <section class="cta-band">
    <div class="hm-container band-grid">
      <div class="words">
        <h2>Ready to clear your team’s questions?</h2>
        <p>Connect a channel, add a worker, and the first ticket clears itself.</p>
      </div>
      <a class="key" :href="withBase('/guide/quick-start')">Get started</a>
    </div>
  </section>
</template>

<style scoped>
.cta-band {
  padding-block: var(--section-gap-s);
  background: var(--color-graphite);
  color: var(--color-graphite-ink);
}
.band-grid {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  justify-content: space-between;
  gap: var(--space-xl);
}
.words {
  display: grid;
  gap: var(--space-lg);
}
h2 {
  max-width: 18ch;
  color: var(--color-graphite-ink);
}
p {
  font-size: var(--text-lead);
  color: var(--color-graphite-muted);
}
.key {
  --shadow-key-accent: 0 3px 0 0 var(--color-accent-edge);
}
</style>
