<script setup lang="ts">
defineProps<{ from: string; to: string; subject: string; body: string; live: boolean }>();
</script>

<template>
  <div class="email" :class="{ live }">
    <dl>
      <div>
        <dt>From</dt>
        <dd class="sender">{{ from }}</dd>
      </div>
      <div>
        <dt>To</dt>
        <dd>{{ to }}</dd>
      </div>
    </dl>
    <p class="subject">{{ subject }}</p>
    <p class="content">{{ body }}</p>
  </div>
</template>

<style scoped>
.email {
  overflow: hidden;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-elv);
}
dl {
  margin: 0;
  padding: 8px 12px;
  background: var(--who-soft);
  font-size: 12px;
  line-height: 1.7;
}
dl div {
  display: flex;
  gap: 8px;
}
dt {
  width: 34px;
  color: var(--vp-c-text-2);
}
dd {
  margin: 0;
  color: var(--vp-c-text-1);
}
.sender {
  font-weight: 700;
  color: var(--who);
}
p {
  margin: 0;
  padding: 0 12px;
  line-height: 1.5;
}
.subject {
  padding-top: 9px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--vp-c-divider);
  font-size: 14px;
  font-weight: 700;
}
.content {
  padding-top: 9px;
  padding-bottom: 12px;
  font-size: 14px;
}
/* The mail drops in, then its subject and body open top to bottom. */
.live {
  animation: arrive 0.5s cubic-bezier(0.16, 1, 0.3, 1) both;
}
.live .subject {
  animation: unfold 0.5s ease-out 0.45s both;
}
.live .content {
  animation: unfold 0.8s ease-out 0.85s both;
}
@keyframes arrive {
  from {
    opacity: 0;
    transform: translateX(-28px) scale(0.96);
  }
}
@keyframes unfold {
  from {
    clip-path: inset(0 0 100% 0);
  }
  to {
    clip-path: inset(0);
  }
}
@media (prefers-reduced-motion: reduce), print {
  .live,
  .live p {
    animation: none;
  }
}
</style>
