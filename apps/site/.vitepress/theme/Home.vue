<script setup lang="ts">
import { useData, withBase } from "vitepress";
import CtaBand from "./CtaBand.vue";
import Field from "./Field.vue";
import Scenarios from "./Scenarios.vue";
import SystemMap from "./SystemMap.vue";

// The words live in index.md's frontmatter.
const { frontmatter } = useData();
</script>

<template>
  <section class="hero">
    <Field />
    <div class="hm-container hero-grid">
      <div class="pitch">
        <h1>{{ frontmatter.pitch.text }}</h1>
        <p class="lead">{{ frontmatter.pitch.tagline }}</p>
        <a
          v-for="action in frontmatter.pitch.actions"
          :key="action.link"
          class="key"
          :href="withBase(action.link)"
          >{{ action.text }}</a
        >
      </div>
      <SystemMap />
    </div>
  </section>

  <Scenarios />

  <ul class="facts hm-container">
    <li v-for="fact in frontmatter.facts" :key="fact.title">
      <a :href="withBase(fact.link)">
        <h3>{{ fact.title }}</h3>
        <p>{{ fact.details }}</p>
      </a>
    </li>
  </ul>

  <CtaBand />
</template>

<style scoped>
.hero {
  position: relative;
  display: grid;
  align-items: center;
  min-height: calc(100svh - var(--vp-nav-height));
  padding-block: var(--space-2xl);
  background-image: radial-gradient(circle, var(--color-glyph-2) 1px, transparent 1.5px);
  background-size: var(--cell-w) var(--cell-h);
}
.hero-grid {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: var(--space-2xl);
  align-items: center;
}
.pitch {
  display: grid;
  justify-items: start;
  gap: var(--space-lg);
  padding: var(--space-lg) var(--space-lg) var(--space-xl) 0;
  background: radial-gradient(closest-side, var(--color-paper) 70%, transparent);
}
h1 {
  font-size: clamp(2.75rem, 5.2vw, 4.75rem);
}
.lead {
  color: var(--color-ink-2);
}
.facts {
  margin-block: 0 var(--section-gap);
  list-style: none;
}
.facts li {
  border-top: 1px solid var(--color-rule);
}
.facts li:last-child {
  border-bottom: 1px solid var(--color-rule);
}
.facts a {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: var(--space-xs) var(--gap-columns);
  align-items: baseline;
  min-height: 96px;
  padding-block: var(--space-lg);
  text-decoration: none;
}
.facts h3 {
  text-decoration: underline transparent;
  text-underline-offset: 0.2em;
}
.facts a:hover h3 {
  text-decoration-color: var(--color-accent);
}
.facts a:active h3 {
  color: var(--color-accent);
}
.facts p {
  max-width: 58ch;
  color: var(--color-ink-2);
}
@media (max-width: 68rem) {
  .hero {
    min-height: 0;
  }
  .hero-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-xl);
  }
}
@media (max-width: 40rem) {
  .facts a {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
