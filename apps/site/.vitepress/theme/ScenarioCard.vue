<script setup lang="ts">
import ChatWindow, { type ChatItem } from "./ChatWindow.vue";

defineProps<{
  title: string;
  situation: string;
  prerequisite?: string;
  oldWay: ChatItem[];
  newWay: ChatItem[];
}>();
</script>

<template>
  <article class="scn">
    <header class="scn-head">
      <h3>{{ title }}</h3>
      <p>{{ situation }}</p>
      <p v-if="prerequisite"><strong>Prerequisite:</strong> {{ prerequisite }}</p>
    </header>
    <div class="scn-chats">
      <ChatWindow kind="old" heading="Old way" :items="oldWay" />
      <ChatWindow kind="new" heading="With ProjectOS" :items="newWay" />
    </div>
  </article>
</template>

<style scoped>
.scn {
  display: grid;
  grid-template-columns: minmax(0, 4fr) minmax(0, 8fr);
  gap: var(--space-lg) var(--gap-columns);
  padding-top: var(--space-2xl);
  border-top: 1px solid var(--color-rule);
}
.scn + .scn {
  margin-top: var(--space-3xl);
}
/* The headline stays beside its two conversations while they scroll past. */
.scn-head {
  position: sticky;
  top: calc(var(--vp-nav-height) + var(--space-lg));
  align-self: start;
}
.scn-head h3 {
  margin: 0;
  font-size: var(--text-title);
}
.scn-head p {
  margin: var(--space-md) 0 0;
  font-size: var(--text-md);
  line-height: 1.55;
  color: var(--color-ink-2);
}
.scn-chats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: var(--space-sm);
}
@media (max-width: 68rem) {
  .scn {
    grid-template-columns: minmax(0, 1fr);
  }
  .scn-head {
    position: static;
  }
}
@media (max-width: 760px) {
  .scn-chats {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
