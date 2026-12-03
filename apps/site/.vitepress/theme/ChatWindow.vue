<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { ICON, type IconName } from "./chatIcons";
import DigestCard from "./DigestCard.vue";
import EmailCard from "./EmailCard.vue";
import SearchWindow from "./SearchWindow.vue";
import TerminalWindow from "./TerminalWindow.vue";
import ThreadWindow from "./ThreadWindow.vue";

export type ChatItem = {
  from: string;
  to?: string; // omitted for activity that sends nothing
  icon: IconName; // what is being sent or done
  via: string;
  text: string;
  // Anything that isn't a chat message gets its own view; `text` is its main line.
  // A "break" skips time and clears the conversation before it.
  view?: "email" | "search" | "thread" | "terminal" | "digest" | "break";
  facts?: string[][]; // digest
  draft?: string; // digest: the text being saved
  sources?: { sender: string; quote: string; tag: string }[]; // digest: messages it is hooked to
  subject?: string; // email
  lines?: string[]; // thread messages, search matches or terminal output
  busy: string; // shown in the processing bubble before the message lands
  note?: { text: string; tone: "pain" | "calm" };
};

const props = defineProps<{ kind: "old" | "new"; heading: string; items: ChatItem[] }>();

const PEOPLE = new Set([
  "Client",
  "Project manager",
  "Developer",
  "Developer A",
  "Developer B",
  "Team head",
]);
const WIPE_MS = 700;
const BUSY_MS = 1100;
// Time to watch and read each view before the next one starts.
const READ_MS = {
  chat: 1900,
  email: 4600,
  search: 2800,
  thread: 2500,
  terminal: 4600,
  digest: 8200,
  break: 2600,
};

const root = ref<HTMLElement | null>(null);
// Server render, no-JS and reduced motion all show the complete conversation.
const shown = ref(props.items.length);
const busy = ref(false);
const playing = ref(false);
const animated = ref(false); // playback controls are available
let timer = 0;
let observer: IntersectionObserver | undefined;

const done = computed(() => shown.value >= props.items.length);

const skip = props.items.findIndex((m) => m.view === "break"); // -1 when there is no break
const wiping = ref(false); // the first scene is fading out
const showEarlier = ref(false);
const skipped = computed(() => skip >= 0 && shown.value > skip);
// While playing, only one scene is on screen. The static page shows both.
const away = (i: number) => {
  if (skip < 0 || !animated.value) return false;
  return skipped.value ? i < skip && !showEarlier.value : i >= skip;
};

const stop = () => {
  window.clearTimeout(timer);
  playing.value = false;
};
const land = () => {
  busy.value = false;
  wiping.value = false;
  shown.value++;
  if (done.value) stop();
  else timer = window.setTimeout(type, READ_MS[props.items[shown.value - 1]!.view ?? "chat"]);
};
const type = () => {
  const isBreak = shown.value === skip;
  if (isBreak) wiping.value = true;
  else busy.value = true;
  timer = window.setTimeout(land, isBreak ? WIPE_MS : BUSY_MS);
};
const play = () => {
  stop();
  showEarlier.value = false;
  if (done.value) shown.value = 0;
  playing.value = true;
  type();
};
const replay = () => {
  shown.value = 0;
  wiping.value = false;
  play();
};
const pause = () => {
  stop();
  busy.value = false;
  wiping.value = false;
};
const onVisibility = () => {
  if (document.visibilityState === "hidden" && playing.value) pause();
};

onMounted(() => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  animated.value = true;
  document.addEventListener("visibilitychange", onVisibility);
  // Play once, the first time the top of the conversation is well inside the screen.
  observer = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      observer?.disconnect();
      replay();
    },
    { rootMargin: "0px 0px -30% 0px" },
  );
  if (root.value) observer.observe(root.value);
});
onBeforeUnmount(() => {
  stop();
  observer?.disconnect();
  document.removeEventListener("visibilitychange", onVisibility);
});

// Each role keeps one colour across all conversations.
const ROLE: Record<string, string> = {
  "Project manager": "pm",
  Developer: "dev",
  "Developer A": "dev",
  "Developer B": "dev",
  "Team head": "head",
  ProjectOS: "os",
};
const role = (name = "") => `role-${ROLE[name] ?? "other"}`;

// The item that just landed plays its own animation. A terminal closes again as soon as
// the next step starts.
const live = (i: number) => animated.value && !done.value && i === shown.value - 1;

const avatar = (name: string): IconName =>
  PEOPLE.has(name) ? "user" : name === "ProjectOS" ? "bot" : "app";
</script>

<template>
  <section ref="root" class="chat" :class="kind">
    <header class="chat-head">
      <h4>{{ heading }}</h4>
      <div v-if="animated" class="ctl">
        <button v-if="!done" type="button" @click="playing ? pause() : play()">
          {{ playing ? "Pause" : "Play" }}
        </button>
        <button type="button" @click="replay">Replay</button>
      </div>
    </header>
    <ol class="log">
      <li
        v-for="(m, i) in items"
        :key="i"
        :class="[
          role(m.from),
          {
            activity: !m.to,
            pending: i >= shown,
            wide: m.view,
            away: away(i),
            wiping: wiping && i < skip,
          },
        ]"
      >
        <div v-if="busy && i === shown" class="bubble-busy" aria-hidden="true">
          <span class="dots"><i /><i /><i /></span>{{ m.busy }}
        </div>
        <div v-if="m.view === 'break'" class="msg skip" :class="{ live: live(i) }">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="ICON.calendar" /></svg>
          <p>{{ m.text }}</p>
          <span class="months" aria-hidden="true"><i /><i /><i /></span>
          <button
            v-if="animated && skipped && !playing"
            type="button"
            :aria-expanded="showEarlier"
            @click="showEarlier = !showEarlier"
          >
            {{ showEarlier ? "Hide" : "Show" }} earlier discussion
          </button>
        </div>
        <div v-else class="msg">
          <span class="avatar" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path :d="ICON[m.to ? avatar(m.from) : m.icon]" /></svg>
          </span>
          <div class="body">
            <p v-if="m.to" class="meta">
              <strong>{{ m.from }}</strong> to <span :class="['to', role(m.to)]">{{ m.to }}</span>
              <span class="via">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="ICON[m.icon]" /></svg>
                {{ m.via }}
              </span>
            </p>
            <DigestCard
              v-if="m.view === 'digest'"
              class="view"
              :title="m.text"
              :facts="m.facts!"
              :draft="m.draft!"
              :sources="m.sources!"
              :live="live(i)"
            />
            <EmailCard
              v-else-if="m.view === 'email'"
              class="view"
              :from="m.from"
              :to="m.to!"
              :subject="m.subject!"
              :body="m.text"
              :live="live(i)"
            />
            <SearchWindow
              v-else-if="m.view === 'search'"
              class="view"
              :query="m.text"
              :matches="m.lines!"
              :live="live(i)"
            />
            <ThreadWindow
              v-else-if="m.view === 'thread'"
              class="view"
              :title="m.text"
              :lines="m.lines!"
              :live="live(i)"
            />
            <TerminalWindow
              v-else-if="m.view === 'terminal'"
              class="view"
              :agent="m.to!"
              :prompt="m.text"
              :lines="m.lines!"
              :live="live(i) && !busy"
            />
            <p v-else class="text">{{ m.text }}</p>
            <p v-if="m.note" class="note" :class="m.note.tone">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path :d="ICON[m.note.tone === 'pain' ? 'pause' : 'check']" />
              </svg>
              {{ m.note.text }}
            </p>
          </div>
        </div>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.chat {
  --accent: var(--vp-c-warning-1);
  --tint: var(--vp-c-warning-soft);
  min-width: 0;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg);
}
.chat.new {
  --accent: var(--vp-c-brand-1);
  --tint: var(--vp-c-brand-soft);
}
.role-pm {
  --who: var(--role-pm);
}
.role-dev {
  --who: var(--role-dev);
}
.role-head {
  --who: var(--role-head);
}
.role-os {
  --who: var(--vp-c-brand-1);
}
.role-other {
  --who: var(--vp-c-text-2);
}
.role-pm,
.role-dev,
.role-head,
.role-os,
.role-other {
  --who-soft: color-mix(in srgb, var(--who) 13%, transparent);
}
svg {
  width: 14px;
  height: 14px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.chat-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 61px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--vp-c-divider);
}
h4 {
  margin: 0;
  font-size: 15px;
  color: var(--accent);
}
.ctl {
  display: flex;
  gap: 8px;
}
button {
  min-width: 44px;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  font-size: 13px;
  color: var(--vp-c-text-1);
  cursor: pointer;
}
button:hover {
  border-color: var(--vp-c-brand-1);
}
button:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}
ul,
ol {
  margin: 0;
  padding: 0;
  list-style: none;
}
.log {
  display: grid;
  gap: 14px;
  padding: 14px 12px 16px;
}
.log li {
  position: relative;
}
.msg {
  display: flex;
  gap: 10px;
  transition:
    opacity 0.3s ease-out,
    transform 0.3s cubic-bezier(0.2, 0.8, 0.2, 1);
}
/* Pending messages keep their space, so the page never jumps. */
.pending .msg {
  opacity: 0;
  transform: translateY(8px);
}
.avatar {
  display: grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: var(--who-soft);
  color: var(--who);
}
.role-os .avatar {
  background: var(--vp-c-brand-1);
  color: var(--vp-c-bg);
}
.avatar svg {
  width: 17px;
  height: 17px;
}
.body {
  min-width: 0;
}
p {
  margin: 0;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 6px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--vp-c-text-2);
}
.meta strong {
  font-size: 13px;
  color: var(--who);
}
.to {
  font-weight: 600;
  color: var(--who);
}
/* ProjectOS stands out from the people: its name is a slowly moving rainbow. */
.role-os .meta strong,
.to.role-os {
  background: linear-gradient(
    90deg,
    hsl(350 85% 56%),
    hsl(30 90% 50%),
    hsl(135 65% 42%),
    hsl(195 85% 46%),
    hsl(265 80% 62%),
    hsl(350 85% 56%)
  );
  background-size: 200% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  color: transparent;
  animation: rainbow 4s linear infinite;
}
@keyframes rainbow {
  to {
    background-position: -200% 0;
  }
}
.wide .body {
  flex: 1;
}
.view {
  margin-top: 6px;
}
.via {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent);
  font-weight: 600;
}
.text {
  display: inline-block;
  margin-top: 4px;
  padding: 8px 12px;
  border-radius: 4px 12px 12px;
  background: var(--who-soft);
  font-size: 14px;
  line-height: 1.5;
  color: var(--vp-c-text-1);
}
.activity .text {
  margin: 0;
  padding: 6px 0;
  background: none;
  font-size: 13px;
  color: var(--vp-c-text-2);
}
.note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.5;
}
.note.pain {
  color: var(--vp-c-warning-1);
}
.note.calm {
  color: var(--vp-c-success-1);
}
.log li.away {
  display: none;
}
.log li.wiping .msg {
  opacity: 0;
  transform: translateY(-24px);
  transition-duration: 0.6s;
}
/* Time passing: a clean break between the two scenes. */
.skip {
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 18px 12px;
  border-block: 1px dashed var(--vp-c-divider);
  text-align: center;
}
.skip > svg {
  width: 28px;
  height: 28px;
  color: var(--vp-c-text-2);
}
.skip p {
  font-size: 18px;
  font-weight: 700;
}
.months {
  display: flex;
  gap: 6px;
}
.months i {
  width: 28px;
  height: 4px;
  border-radius: 2px;
  background: var(--accent);
}
.skip.live > svg {
  animation: flip 0.55s ease-in-out 3;
}
.skip.live .months i {
  animation: month 0.4s ease-out 0.35s both;
}
.skip.live .months i:nth-child(2) {
  animation-delay: 0.9s;
}
.skip.live .months i:nth-child(3) {
  animation-delay: 1.45s;
}
@keyframes flip {
  50% {
    transform: rotateX(80deg);
  }
}
@keyframes month {
  from {
    opacity: 0.15;
    transform: scaleX(0.3);
  }
}
.bubble-busy {
  position: absolute;
  top: 0;
  left: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 100%;
  padding: 8px 12px;
  border-radius: 999px;
  background: var(--vp-c-bg-soft);
  font-size: 13px;
  color: var(--vp-c-text-2);
}
.dots {
  display: flex;
  gap: 3px;
}
.dots i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  animation: blink 0.9s ease-in-out infinite;
}
.dots i:nth-child(2) {
  animation-delay: 0.15s;
}
.dots i:nth-child(3) {
  animation-delay: 0.3s;
}
@keyframes blink {
  50% {
    opacity: 0.25;
    transform: translateY(-2px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .role-os .meta strong,
  .to.role-os {
    animation: none;
  }
  .skip.live > svg,
  .skip.live .months i {
    animation: none;
  }
  .msg {
    transition: none;
  }
}
@media print {
  .log li.away {
    display: block;
  }
  .skip button {
    display: none;
  }
  .ctl,
  .bubble-busy {
    display: none;
  }
  .pending .msg {
    opacity: 1;
    transform: none;
  }
}
</style>

<style>
/* Role colours, kept apart from the amber and blue that mark the two ways. */
:root {
  --role-pm: #7c3aad;
  --role-dev: #0b7268;
  --role-head: #b4235a;
}
.dark {
  --role-pm: #c99bf0;
  --role-dev: #5fd0c0;
  --role-head: #f58bb4;
}
</style>
