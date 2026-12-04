<script setup lang="ts">
import { nextTick, ref } from "vue";
import ScenarioCard from "./ScenarioCard.vue";
import type { ChatItem } from "./ChatWindow.vue";

type Scenario = {
  id: string;
  title: string;
  situation: string;
  prerequisite?: string;
  oldWay: ChatItem[];
  newWay: ChatItem[];
};

const scenarios: Scenario[] = [
  {
    id: "estimate",
    title: "Project managers need a developer to get answers from the code",
    situation:
      "Example: a client asks how long a PHP upgrade would take. The project manager can't read the source code, so a developer has to stop and look, often just to pass the question to a coding agent.",
    prerequisite:
      "The project manager has connected their email to ProjectOS and turned on tasks from email.",
    oldWay: [
      {
        from: "Client",
        to: "Project manager",
        icon: "mail",
        via: "Email",
        text: "How long would it take to move our site to a current PHP version?",
        busy: "Client is typing…",
        view: "email",
        subject: "PHP upgrade estimate",
      },
      {
        from: "Project manager",
        to: "Developer",
        icon: "ping",
        via: "Ping",
        text: "Got a minute? A client needs a PHP upgrade estimate.",
        busy: "Project manager is typing…",
        note: {
          text: "Developer pauses their current task",
          tone: "pain",
        },
      },
      {
        from: "Developer",
        to: "Coding agent",
        icon: "terminal",
        via: "Terminal",
        view: "terminal",
        text: "Which PHP version are we on, and what would an upgrade take?",
        lines: [
          "Reading the project…",
          "Found the PHP version it runs on",
          "Listed the deprecated calls",
          "Wrote up the upgrade steps",
        ],
        busy: "Developer is opening a terminal…",
      },
      {
        from: "Developer",
        to: "Project manager",
        icon: "report",
        via: "Estimate",
        text: "I checked the code. Here's the estimate.",
        busy: "Developer is writing the estimate…",
        note: {
          text: "Project manager still has to reply to the client",
          tone: "pain",
        },
      },
    ],
    newWay: [
      {
        from: "Client",
        to: "Project manager",
        icon: "mail",
        via: "Email",
        text: "How long would it take to move our site to a current PHP version?",
        busy: "Client is typing…",
        view: "email",
        subject: "PHP upgrade estimate",
      },
      {
        from: "ProjectOS",
        icon: "search",
        via: "",
        text: "Triggered by the new email in the project manager's inbox. Saw an estimate request and started on it without replying to the client.",
        busy: "ProjectOS is checking the new email…",
      },
      {
        from: "ProjectOS",
        to: "Project channel",
        icon: "chat",
        via: "Update",
        text: "I received a client email about a PHP upgrade and started the estimate.",
        busy: "ProjectOS is typing…",
      },
      {
        from: "ProjectOS",
        icon: "code",
        via: "",
        text: "Read the source code and wrote up findings and an estimate.",
        busy: "ProjectOS is reading the code…",
      },
      {
        from: "ProjectOS",
        to: "Project channel",
        icon: "report",
        via: "Estimate",
        text: "The estimate is ready. Please verify it. Nothing has been sent to the client.",
        busy: "ProjectOS is typing…",
        note: {
          tone: "calm",
          text: "Your team verifies before anything goes out",
        },
      },
      {
        from: "ProjectOS",
        icon: "pause",
        via: "",
        text: "Waiting for the team's next action.",
        busy: "ProjectOS is waiting…",
      },
    ],
  },
  {
    id: "decision",
    title: "The reason behind a decision gets lost",
    situation:
      "Example: the project manager and developers decide how to build report export. Three months later, the team head asks why.",
    oldWay: [
      {
        from: "Project manager",
        to: "Team chat",
        icon: "chat",
        via: "Message",
        text: "The client needs to export large reports. How should we build it?",
        busy: "Project manager is typing…",
      },
      {
        from: "Developer A",
        to: "Team chat",
        icon: "chat",
        via: "Message",
        text: "We could create the file as soon as they click.",
        busy: "Developer A is typing…",
      },
      {
        from: "Developer B",
        to: "Team chat",
        icon: "chat",
        via: "Message",
        text: "Large reports would time out. A background job that emails a link is safer.",
        busy: "Developer B is typing…",
      },
      {
        from: "Project manager",
        to: "Team chat",
        icon: "chat",
        via: "Message",
        text: "Agreed. Let's build the background job.",
        busy: "Project manager is typing…",
      },
      {
        from: "Time",
        icon: "calendar",
        via: "",
        text: "3 months pass",
        busy: "",
        view: "break",
      },
      {
        from: "Team head",
        to: "Team chat",
        icon: "chat",
        via: "Question",
        text: "Why does export email a link instead of downloading right away?",
        busy: "Team head is typing…",
      },
      {
        from: "Project manager",
        to: "Team head",
        icon: "chat",
        via: "Reply",
        text: "Sorry, I don't remember.",
        busy: "Project manager is typing…",
      },
      {
        from: "Developer A",
        to: "Team head",
        icon: "chat",
        via: "Reply",
        text: "Not sure. Was it something about timeouts?",
        busy: "Developer A is typing…",
        note: {
          tone: "pain",
          text: "Nobody can remember",
        },
      },
      {
        from: "Team head",
        to: "Chat search",
        icon: "search",
        via: "Search",
        text: "export",
        busy: "Team head is typing…",
        view: "search",
        lines: ["Thread 1: can we move the export button?", "Thread 2: export is slow today"],
      },
      {
        from: "Old threads",
        to: "Team head",
        icon: "threads",
        via: "Thread 1",
        text: "Can we move the export button?",
        busy: "Opening the first result…",
        note: {
          text: "Not the one, 1 thread read",
          tone: "pain",
        },
        view: "thread",
        lines: [
          "Where should it go?",
          "Top right, I think",
          "Updated the mockup",
          "Looks good to me",
          "Shipping it today",
        ],
      },
      {
        from: "Old threads",
        to: "Team head",
        icon: "threads",
        via: "Thread 2",
        text: "Export is slow today",
        busy: "Opening the next result…",
        note: {
          text: "Not the one, 2 threads read",
          tone: "pain",
        },
        view: "thread",
        lines: [
          "Anyone else seeing this?",
          "Yes, since this morning",
          "Checking the logs",
          "Seems fine now",
          "Closing this one",
        ],
      },
      {
        from: "Team head",
        to: "Chat search",
        icon: "search",
        via: "Search",
        text: "download",
        busy: "Team head is typing…",
        view: "search",
        lines: ["Thread 3: download job keeps failing"],
      },
      {
        from: "Old threads",
        to: "Team head",
        icon: "threads",
        via: "Thread 3",
        text: "Download job keeps failing",
        busy: "Opening another result…",
        note: {
          text: "3 threads read",
          tone: "pain",
        },
        view: "thread",
        lines: [
          "It failed again",
          "Can someone retry it?",
          "Retried, it passed",
          "We talked about this before…",
          "Does anyone have the link?",
        ],
      },
      {
        from: "Team head",
        to: "Team chat",
        icon: "chat",
        via: "Message",
        text: "I still can't tell why, or who decided.",
        busy: "Team head is typing…",
      },
    ],
    newWay: [
      {
        from: "Project manager",
        to: "Team chat",
        icon: "chat",
        via: "Message",
        text: "The client needs to export large reports. How should we build it?",
        busy: "Project manager is typing…",
      },
      {
        from: "Developer A",
        to: "Team chat",
        icon: "chat",
        via: "Message",
        text: "We could create the file as soon as they click.",
        busy: "Developer A is typing…",
      },
      {
        from: "Developer B",
        to: "Team chat",
        icon: "chat",
        via: "Message",
        text: "Large reports would time out. A background job that emails a link is safer.",
        busy: "Developer B is typing…",
      },
      {
        from: "Project manager",
        to: "Team chat",
        icon: "chat",
        via: "Message",
        text: "Agreed. Let's build the background job.",
        busy: "Project manager is typing…",
      },
      {
        from: "ProjectOS",
        icon: "memory",
        via: "",
        view: "digest",
        text: "Digest: memory point saved",
        busy: "ProjectOS is digesting the discussion…",
        draft:
          "Build export as a background job that emails a link, because large reports would time out on click.",
        facts: [
          ["Decision", "Build export as a background job that emails a link"],
          ["Why", "Large reports would time out on click"],
          ["Who", "Project manager, Developer A, Developer B"],
        ],
        sources: [
          {
            sender: "Project manager",
            quote: "Agreed. Let's build the background job.",
            tag: "Decided",
          },
          {
            sender: "Developer B",
            quote: "Large reports would time out. A background job that emails a link is safer.",
            tag: "Raised it",
          },
        ],
      },
      {
        from: "Time",
        icon: "calendar",
        via: "",
        text: "3 months pass",
        busy: "",
        view: "break",
      },
      {
        from: "Team head",
        to: "ProjectOS",
        icon: "chat",
        via: "Question",
        text: "Why does export email a link instead of downloading right away?",
        busy: "Team head is typing…",
      },
      {
        from: "ProjectOS",
        icon: "search",
        via: "",
        text: "Read its memory and located the history.",
        busy: "ProjectOS is reading its memory…",
      },
      {
        from: "ProjectOS",
        to: "Team head",
        icon: "chat",
        via: "Reply",
        text: "Large reports would time out on click, so the team chose a background job. Here's who decided, with links to the original messages.",
        busy: "ProjectOS is typing…",
        note: {
          text: "Answered from memory, no searching",
          tone: "calm",
        },
      },
    ],
  },
  {
    id: "copy",
    title: "A one-line change takes up a developer's time",
    situation: "Example: the project manager wants one line of text changed on the marketing site.",
    oldWay: [
      {
        from: "Project manager",
        to: "Developer",
        icon: "chat",
        via: "Message",
        text: "We need to change one line on the marketing site. I'll raise a ticket.",
        busy: "Project manager is typing…",
      },
      {
        from: "Project manager",
        to: "Jira",
        icon: "ticket",
        via: "Ticket",
        text: "New ticket: update the marketing copy. Assigned to Developer.",
        busy: "Project manager is writing a ticket…",
      },
      {
        from: "Jira",
        to: "Developer",
        icon: "ticket",
        via: "Ticket",
        text: "Assigned to you: update the marketing copy.",
        busy: "Ticket is waiting to be picked up…",
        note: {
          text: "Developer switches task and checks out the latest code",
          tone: "pain",
        },
      },
      {
        from: "Developer",
        to: "Claude Code",
        icon: "terminal",
        via: "Terminal",
        text: "Change this line on the marketing page.",
        busy: "Developer is typing…",
        view: "terminal",
        lines: [
          "Found the line on the marketing page",
          "Updated the copy",
          "Ready for a pull request",
        ],
      },
      {
        from: "Developer",
        to: "GitHub",
        icon: "pr",
        via: "Pull request",
        text: "Opened a pull request with the new copy.",
        busy: "Developer is submitting a PR…",
      },
      {
        from: "GitHub",
        to: "Developer",
        icon: "link",
        via: "Preview",
        text: "The preview is ready.",
        busy: "Pipeline is deploying a preview…",
      },
      {
        from: "Developer",
        to: "Project manager",
        icon: "link",
        via: "Preview link",
        text: "Here's the preview link.",
        busy: "Developer is typing…",
        note: {
          text: "One line of text, passed back and forth",
          tone: "pain",
        },
      },
    ],
    newWay: [
      {
        from: "Project manager",
        to: "ProjectOS",
        icon: "chat",
        via: "Message",
        text: "Please change this line on the marketing site.",
        busy: "Project manager is typing…",
      },
      {
        from: "ProjectOS",
        icon: "pr",
        via: "",
        text: "Made the change and submitted a PR. The pipeline deployed a preview.",
        busy: "ProjectOS is working on it…",
      },
      {
        from: "ProjectOS",
        to: "Project manager",
        icon: "link",
        via: "Preview link",
        text: "Your preview is ready. Here's the link.",
        busy: "ProjectOS is typing…",
      },
      {
        from: "Project manager",
        to: "Developer",
        icon: "review",
        via: "Review",
        text: "Can you review this change?",
        busy: "Project manager is typing…",
        note: {
          text: "Developer checks the CI result and approves",
          tone: "calm",
        },
      },
    ],
  },
];

const TAB_LABEL: Record<string, string> = {
  estimate: "PM can't see the code",
  decision: "Nobody remembers why",
  copy: "Small edits need a developer",
};

// Only the selected story is mounted, so it plays from the start and nothing runs unseen.
const active = ref(0);
const tabs = ref<HTMLButtonElement[]>([]);
const onKey = async (event: KeyboardEvent) => {
  const last = scenarios.length - 1;
  const next = {
    ArrowRight: active.value === last ? 0 : active.value + 1,
    ArrowLeft: active.value === 0 ? last : active.value - 1,
    Home: 0,
    End: last,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  active.value = next;
  await nextTick();
  tabs.value.find((tab) => tab.id === `tab-${scenarios[next]!.id}`)?.focus();
};
</script>

<template>
  <section class="scenarios hm-container" aria-label="Three scenarios, old way versus ProjectOS">
    <header class="scn-intro">
      <h2>Case study</h2>
      <div>
        <p class="lead">
          Three everyday requests, first the way most teams handle them today, then with ProjectOS.
        </p>
        <p class="legend">Messages are illustrative.</p>
      </div>
    </header>
    <div class="tabs" role="tablist" aria-label="Scenarios" @keydown="onKey">
      <button
        v-for="(s, i) in scenarios"
        :id="`tab-${s.id}`"
        :key="s.id"
        ref="tabs"
        type="button"
        role="tab"
        :aria-selected="i === active"
        :aria-controls="`panel-${s.id}`"
        :tabindex="i === active ? 0 : -1"
        @click="active = i"
      >
        {{ TAB_LABEL[s.id] }}
      </button>
    </div>
    <div
      v-for="(s, i) in scenarios"
      v-show="i === active"
      :id="`panel-${s.id}`"
      :key="s.id"
      role="tabpanel"
      :aria-labelledby="`tab-${s.id}`"
    >
      <ScenarioCard v-if="i === active" v-bind="s" />
    </div>
  </section>
</template>

<style scoped>
.scenarios {
  padding-block: var(--section-gap-s);
}
.scn-intro {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: var(--space-md) var(--gap-columns);
  align-items: end;
  margin-bottom: var(--space-2xl);
}
.lead {
  color: var(--color-ink-2);
}
.legend {
  margin-top: var(--space-xs);
  font-size: var(--text-sm);
  color: var(--color-muted);
}
.tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-xs);
  margin-bottom: var(--space-xl);
  padding: var(--space-xs) var(--space-xs) var(--space-sm);
  border: 1px solid var(--color-rule);
  border-radius: var(--radius-card);
  background: var(--color-paper-3);
}
.tabs button {
  min-height: 48px;
  padding: var(--space-xs) var(--space-md);
  border: 1px solid var(--color-rule-2);
  border-radius: var(--radius-input);
  background: var(--color-key-face);
  box-shadow: var(--shadow-key);
  font: 500 var(--text-md) / 1.3 var(--font-display);
  color: var(--color-ink);
  cursor: pointer;
  transition:
    transform var(--dur-micro) var(--ease-out),
    box-shadow var(--dur-micro) var(--ease-out);
}
.tabs button:hover {
  transform: translateY(-1px);
}
.tabs button:active,
.tabs button[aria-selected="true"] {
  transform: translateY(3px);
  box-shadow: var(--shadow-key-press);
}
.tabs button[aria-selected="true"] {
  border-color: var(--color-accent);
  background: var(--color-accent-wash);
  color: var(--color-accent);
}
.tabs button:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}
@media (max-width: 60rem) {
  .scn-intro {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 52rem) {
  .tabs {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
