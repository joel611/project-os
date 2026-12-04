<script setup lang="ts">
defineProps<{ from: string; to: string; subject: string; body: string; live: boolean }>();
</script>

<template>
  <div class="wrap" :class="{ live }">
    <!-- A macOS-style banner slides in from the right, then folds into the card below. -->
    <div v-if="live" class="banner" aria-hidden="true">
      <span class="app"
        ><svg viewBox="0 0 24 24"><path d="M3 6h18v12H3zM3 6l9 7 9-7" /></svg
      ></span>
      <span class="txt">
        <span class="top"><strong>Mail</strong><em>now</em></span>
        <span class="who">{{ from }}</span>
        <span class="sub">{{ subject }}</span>
      </span>
    </div>
    <div class="email">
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
  padding: var(--space-xs) var(--space-sm);
  background: var(--who-soft);
  font-size: 12px;
  line-height: 1.7;
}
dl div {
  display: flex;
  gap: var(--space-xs);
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
  font-weight: 600;
  color: var(--who);
}
p {
  margin: 0;
  padding: 0 var(--space-sm);
  line-height: 1.5;
}
.subject {
  padding-top: var(--space-xs);
  padding-bottom: var(--space-xs);
  border-bottom: 1px solid var(--vp-c-divider);
  font-size: 14px;
  font-weight: 600;
}
.content {
  padding-top: var(--space-xs);
  padding-bottom: var(--space-sm);
  font-size: 14px;
}
.wrap {
  position: relative;
}
.banner {
  position: absolute;
  z-index: 1;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  gap: var(--space-sm);
  align-items: center;
  padding: var(--space-sm) var(--space-sm);
  border-radius: 14px;
  background: color-mix(in srgb, var(--vp-c-bg-elv) 82%, transparent);
  backdrop-filter: blur(14px);
  box-shadow: 0 8px 24px var(--color-shadow);
  transform-origin: top center;
  pointer-events: none;
  animation:
    slide 0.55s cubic-bezier(0.16, 1, 0.3, 1) both,
    fold 0.5s ease-in 1.5s forwards;
}
.app {
  display: grid;
  flex: none;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  background: var(--brand-drive);
}
.app svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: var(--brand-ink);
  stroke-width: 1.7;
  stroke-linejoin: round;
}
.txt {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  font-size: 12px;
  line-height: 1.35;
}
.top {
  display: flex;
  justify-content: space-between;
  gap: var(--space-xs);
  color: var(--vp-c-text-2);
  font-size: 12px;
}
.top em {
  font-style: normal;
}
.who {
  font-weight: 600;
  color: var(--vp-c-text-1);
}
.sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--vp-c-text-2);
}
/* The card stays hidden while the banner shows, then unfolds from the banner's place. */
.live .email {
  animation: open 0.55s ease-out 1.75s both;
}
.live .subject {
  animation: unfold 0.5s ease-out 2s both;
}
.live .content {
  animation: unfold 0.8s ease-out 2.3s both;
}
@keyframes slide {
  from {
    opacity: 0;
    transform: translateX(110%);
  }
}
@keyframes fold {
  to {
    opacity: 0;
    transform: scaleY(0.2) scaleX(0.96);
  }
}
@keyframes open {
  from {
    opacity: 0;
    transform: scaleY(0.4);
    transform-origin: top center;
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
  .banner {
    display: none;
  }
  .live .email,
  .live p {
    animation: none;
  }
}
</style>
