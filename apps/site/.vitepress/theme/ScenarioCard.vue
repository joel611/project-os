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
.scn + .scn {
  margin-top: var(--space-xl);
}
.scn-head {
  margin-bottom: var(--space-sm);
}
.scn-head h3 {
  margin: 0;
  border: none;
  padding: 0;
  font-size: 20px;
  line-height: 1.35;
  letter-spacing: -0.01em;
  max-width: none;
  text-wrap: balance;
}
.scn-head p {
  margin: var(--space-2xs) 0 0;
  font-size: 14px;
  line-height: 1.5;
  color: var(--vp-c-text-2);
}
.scn-chats {
  display: grid;
  grid-template-columns: 1fr 1fr;
  align-items: start;
  gap: var(--space-sm);
}
@media (max-width: 760px) {
  .scn-chats {
    grid-template-columns: 1fr;
  }
}
</style>
