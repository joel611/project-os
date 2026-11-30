# Project Agent – Technical Architecture (v2.4)

**Status:** Ticket model + MCP Worker interface locked. Pull assignment model chosen. Every Coordinator caller authenticates (§3.1).  
**Previous:** v2.3 (MCP Worker interface)  
**Last updated:** 2026-11-04

## Table of Contents

- [1. High-Level Architecture](#1-high-level-architecture)
  - [Design Principles](#design-principles)
- [2. Component Responsibilities](#2-component-responsibilities)
  - [2.1 Channel Adapters (Ingress)](#21-channel-adapters-ingress)
  - [2.2 Coordinator Service (Agent Loop + Project Memory + Tickets + MCP)](#22-coordinator-service-agent-loop--project-memory--tickets--mcp)
  - [2.3 Workers](#23-workers)
- [3. Worker Interface (MCP)](#3-worker-interface-mcp)
  - [3.1 Auth stance](#31-auth-stance)
  - [3.1a Assignment model: pull](#31a-assignment-model-pull)
  - [3.2 MCP Server (owned by Coordinator)](#32-mcp-server-owned-by-coordinator)
- [4. Core Data Model](#4-core-data-model)
  - [Org (lightweight)](#org-lightweight)
  - [Project](#project)
  - [ProjectSource](#projectsource)
  - [MemoryEntry](#memoryentry)
  - [Ticket  (the central work item)](#ticket--the-central-work-item)
  - [TicketEvent  (conversation + status log on the ticket)](#ticketevent--conversation--status-log-on-the-ticket)
  - [Worker  (registry + health)](#worker--registry--health)
  - [User](#user)
- [5. Key Runtime Flows](#5-key-runtime-flows)
  - [5.1 Normal Discord message → Ticket](#51-normal-discord-message--ticket)
  - [5.2 Long-running ticket with follow-ups](#52-long-running-ticket-with-follow-ups)
  - [5.3 Email message](#53-email-message)
  - [5.4 Admin configuration (Discord)](#54-admin-configuration-discord)
  - [5.5 Coordinator health checks (ticket time + worker health)](#55-coordinator-health-checks-ticket-time--worker-health)
  - [5.6 POC deployment: local Docker Compose](#56-poc-deployment-local-docker-compose)
  - [5.7 Per-person Google and GitHub access](#57-per-person-google-and-github-access)
- [6. API Surface](#6-api-surface)
  - [For Web UI / Admin (HTTP)](#for-web-ui--admin-http)
  - [For Workers (MCP only)](#for-workers-mcp-only)
  - [Internal (used by agent loop)](#internal-used-by-agent-loop)
- [7. Open / Deferred Items](#7-open--deferred-items)
- [8. Monorepo Layout & Provider Architecture](#8-monorepo-layout--provider-architecture)
  - [8.1 Targets](#81-targets)
  - [8.2 Clean architecture: ports and adapters](#82-clean-architecture-ports-and-adapters)
  - [8.3 Folder structure](#83-folder-structure)
  - [8.4 Dependency rules](#84-dependency-rules)
  - [8.5 Notes and conflicts](#85-notes-and-conflicts)
  - [8.6 Pi Durable + Jev](#86-pi-durable--jev)
- [9. Migration Note](#9-migration-note)

---

## 1. High-Level Architecture

Three main moving parts:

```
┌──────────────────────┐     ┌─────────────────────────────────────────────┐
│  Channel Adapters    │     │         Coordinator Service                 │
│                      │     │                                             │
│  • Discord bot       │────▶│  • Pi Durable agent loop                    │
│  • Email ingestion   │     │  • Jev classifier                           │
│  • Chatbot client    │     │  • Project Memory (data + logic)            │
│                      │     │  • Outbound replies                         │
└──────────────────────┘     │  • Admin conversation handling              │
                             │  • Ticket creation, assignment, orchestration│
                             │  • MCP Server (tools for Workers)           │
                             │                                             │
                             │  APIs:                                      │
                             │  - Web UI (projects, sources, settings)     │
                             │  - MCP (Workers: tickets + project memory)  │
                             └──────────────────────┬──────────────────────┘
                                                    │
                         MCP tools                  │  Coordinator assigns ticket;
                         (ticket + memory)          │  Worker pulls it on session start
                                                    ▼
                             ┌─────────────────────────────────────────────┐
                             │              Workers                        │
                             │  Daytona + Pi  ·  Local Claude Code / Pi    │
                             │  (MCP client, work on tickets)              │
                             └─────────────────────────────────────────────┘
```

### Design Principles

| Principle | Meaning |
|-----------|---------|
| Ticket-driven work | Coordinator creates a **Ticket**, assigns a Worker. All internal communication, status, and results live on that ticket (like a real-world work ticket). |
| Thin Coordinator | Classifies intent, resolves project, creates/assigns tickets, owns all outbound messaging to channels. Can ask Workers for status or post follow-ups on the ticket. |
| Workers pull and execute tickets via MCP | On session start, look for tickets assigned but not yet picked up, claim one, then work it through MCP tools, read/write Project Memory, post status and results **on the ticket**. Never talk to channels directly. |
| Project Memory is the source of truth | Channel → Project mapping, sources, default reply targets, and durable project knowledge. Accessible by Coordinator, Workers (via MCP), and Web UI. |
| Pull assignment | Coordinator only marks a ticket `assigned` (to a worker / worker type). Workers find and claim their work; the Coordinator never pushes into a Worker. |
| Every caller authenticates | A Worker calls MCP with a Bearer token: a registered device (a personal Worker someone added with `/register-worker`, or a shared Worker an admin added with `/register-worker shared:True`) with its device secret (§5.8), and a sandbox session with the token the Coordinator handed it at launch. Either one acts only as its own worker id and reaches only its own tickets. The web dashboard signs in, and only Channel Adapters may post messages, commands and prompt answers (§3.1). |
| 1:1 Channel → Project | One Discord channel belongs to exactly one project. |
| Admin via conversation + Web UI | Admins configure projects/sources via the dedicated admin Discord channel or the web interface. |

---

## 2. Component Responsibilities

### 2.1 Channel Adapters (Ingress)

Thin adapters only. No business logic.

**Jobs:**
1. Receive external event (Discord message, email, etc.)
2. Normalize into a common inbound message shape
3. Forward to Coordinator
4. When instructed by Coordinator, post a reply to the specified channel

**Common inbound message shape:**

```ts
{
  channelType: "discord" | "email" | "chat",
  externalId: string,          // message id
  channelId: string,           // Discord channel id / email address / conversation id
  threadId?: string,
  sender: {
    id: string,
    name?: string,
    email?: string
  },
  content: string,
  raw: any,
  receivedAt: string
}
```

#### Discord Adapter
- Listens to the Admin channel + all project-bound channels
- Forwards every relevant human message to Coordinator
- Executes reply instructions from Coordinator (post to channel / thread)
- Does **not** decide project ownership or intent

#### Email Adapter
- Receives inbound email (webhook or polling)
- Normalizes to the same message shape (`channelId` = recipient address)
- Forwards to Coordinator
- Does **not** reply directly unless Coordinator explicitly instructs it
- Typical outcome: Coordinator posts a summary to the project’s default Discord channel

---

### 2.2 Coordinator Service (Agent Loop + Project Memory + Tickets + MCP)

Single bounded context that owns:

- Pi Durable agent loop (§8.6)
- Jev intent classifier (§8.6)
- Project Memory data and logic
- **Ticket lifecycle** (create, assign, follow-up, close)
- **MCP Server** exposing tools to Workers
- Outbound messaging to channels
- Admin conversation handling
- APIs for Web UI

**On every inbound message the Coordinator:**

1. Resolves `channelId` → Project (via ProjectSource lookup)
2. Loads project context + sources + memory
3. Runs Jev to classify intent
4. **Creates a Ticket** and assigns it to a Worker
5. Leaves the ticket in `assigned`; the Worker picks it up on its next session start (pull model). A sandbox pick is launched with its own MCP token (§3.1).
6. For long-running work: can post follow-ups or ask status **on the ticket**
7. Reads final result from the ticket
8. Decides reply content + destination (from Project Memory rules)
9. Instructs the relevant Channel Adapter to post the reply

**Ticket = the internal work item** (mirrors a real-world ticket):
- Initial request and context
- Assignment to Worker
- Status updates and progress from Worker
- Coordinator follow-up questions / clarifications
- Intermediate findings
- Final result
- Links to any MemoryEntries created while working the ticket

The channel (Discord / email) only sees what the Coordinator chooses to surface — just like a customer only sees curated updates from a PM, not internal ticket chatter.

**Project channels need an @mention.** In a project's Discord channel, the Coordinator only acts on top-level messages that @mention the bot (a reply to the bot's message counts); other messages are left alone so people can talk among themselves. The adapter sets `InboundMessage.mentionsBot` and strips the mention from the content. Messages inside a thread are handled without a mention, since a thread is already a conversation with the bot, and the admin channel is unchanged. `DISCORD_REQUIRE_MENTION=false` turns the rule off.

**Optional member roles.** With `DISCORD_MEMBER_ROLE_IDS` set (comma-separated role ids), the Discord adapter drops messages from people who hold none of those roles before they reach the Coordinator, and answers their slash commands with a private refusal. People in `ADMIN_USER_IDS` always pass, whatever roles they hold. Unset means everyone in the server can trigger the bot.

**Server chat only.** The bot ignores DMs: the adapter drops DM messages, slash commands are registered without DM permission, and a DM interaction that still arrives gets a private "server only" reply.

**Ticket threads (Discord)**
- A new ticket gets its own thread: the Coordinator asks the Discord adapter to open one on the message that created it (`ChannelGateway.createThread` → the adapter's `/threads`), records it in `ticket_threads`, and posts a short note there. A new request already made inside a thread uses that thread instead.
- A message in a ticket's thread is classified with that ticket as `ticket_context` (title, ask, status, an excerpt of its last result), and the classifier also answers a `scope` question (`in_scope` / `out_of_scope`). A confident `status_question` is answered about that ticket alone. Confident `chit_chat` on a finished ticket does nothing. A confident `new_request` that is confidently `out_of_scope` posts a "New ticket / Part of this ticket" prompt; the click replays the message: "New ticket" opens a ticket in a new channel thread (no starter message, since a thread message can't start one) and posts its link in the old thread, "Part of this ticket" treats it as a follow-up. If the prompt can't be posted, or anything else, the message is a `follow_up` on that ticket. A follow-up in a `completed`, `failed` or `blocked` ticket's thread reopens the ticket (`→ open`, worker and last run cleared, a `reopened` audit entry and `system` event) and places it again, so the next Worker reads the earlier result and the new ask on the same ticket. A Worker sets `blocked` and ends its session when it needs input, so for a blocked ticket this is how it resumes: any thread message does it (even small talk such as "try again"), and so does a button answer to its `ticket_ask` prompt. A `cancelled` ticket stays closed: the thread says so and points back to the channel.
- The completion reply goes to the ticket's thread; tickets without one still reply in the project's default response source.
- The bot needs **Create Public Threads** and **Send Messages in Threads**. If Discord refuses, the ticket is created anyway, without a thread.
- Once a message passes the gates (dedupe, admin list, @mention, linked channel), the Coordinator asks the adapter to react 👀 on it (`ChannelGateway.react` → the adapter's `/reactions`) before classifying, so the sender knows it was received. Filtered messages get no reaction. The bot needs **Add Reactions**; if Discord refuses, handling carries on.

**Admin channel special behaviour**
- Dedicated Discord channel for configuration
- Admin can create projects, add sources, set default channels, and ask about ticket status
- Creating a project also creates its own Discord channel (via `ChannelGateway.createChannel` → the Discord adapter's `/channels`) and links it as the default reply channel, unless the admin asks to link an existing channel instead, or `DISCORD_PROJECT_CHANNEL_AUTO_CREATE=false` turns it off for the Coordinator. The bot needs **Manage Channels** in `DISCORD_GUILD_ID`; if Discord refuses, the project is still created and the admin is told why
- `/project-create name:<name> [instructions:<text>]` is a Discord slash command for the same action without the LLM. The Discord adapter registers it (on `DISCORD_GUILD_ID`, else globally) and forwards each use as a `SlashCommand` to the Coordinator's `POST /commands`, which runs the admin `create_project` action. The Coordinator only runs it in `ADMIN_CHANNEL_ID` for `ADMIN_USER_IDS`; elsewhere the reply is private (ephemeral) and nothing is created. Discord can't scope a bot's command to one channel, so the command is visible everywhere and refused outside the admin channel
- `/source-add link:<link> [alias:<name>] [description:<text>]` links a GitHub repo or Google Drive folder to the project whose channel (or thread) it runs in. It reads the link with the same `detectSource` the dashboard uses (`@project-os/contracts`), so a repo URL, `owner/repo`, a Drive folder URL or a bare folder id all work. A repo's alias defaults to its name; a Drive folder needs one. Anyone past the member role gate can run it in a project channel; the reply is private
- Coordinator authenticates the speaker as admin and acts accordingly

**Web UI**
- Thin client against the same Coordinator APIs
- View / create / update projects, sources, settings, memory, tickets
- Admin-only for mutation

---

### 2.3 Workers

Execution engines that work **on tickets** via MCP.

**Two supported modes:**

| Mode | Description |
|------|-------------|
| Daytona + Pi | Ephemeral sandbox running Pi. Tool calls happen inside the sandbox; MCP client talks to Coordinator. |
| Local agent via network | Claude Code, Pi, or other agents exposed over the network. Same MCP tools. |

**Session start (pull model):**

Every Worker session begins with a fixed instruction (system prompt / startup hook for local agents, boot script for Daytona):

> On session start, call `ticket_list_assigned` with your `worker_id`. If any ticket is `assigned` but not yet picked up, claim the oldest one with `ticket_claim`, then work it via `ticket_get`, posting progress and results on the ticket. If none, end the session. When the ticket reaches a terminal status (`completed`, `failed`, `cancelled`), end the session.

**Local Watcher (how local Workers get started):**

A small program that runs on a registered computer. It polls for work and launches local Claude Code. It runs only after registering with a one-time code (§5.8), which makes the computer one of two kinds:

- **Personal:** someone runs `/register-worker` in Discord and pastes the one-line command it gives them. The computer is then their own Worker: it gets only the tickets they start, while it is online.
- **Shared:** an admin runs `/register-worker shared:True` in the admin channel and does the same on a computer for the team. It has no owner and takes anyone's tickets, up to `SHARED_WORKER_MAX_TICKETS` at a time.

The fixed shared Watcher of the original POC (unregistered, polling as `WORKER_ID`) is gone: an unregistered Watcher refuses to start.

- Config: Coordinator MCP endpoint, `worker_id` (e.g. `joel-local-claude`), `worker_type = local`, poll interval (default 5 min), max concurrent sessions (default 1).
- Every 5 minutes: call `ticket_list_assigned` for its `worker_id`.
- Before a session, it prepares the ticket's workspace, `~/.config/project-os/workspaces/tickets/<ticket id>/`: for each `github_repo` source of the project (`project_sources_list`), a git worktree at `<alias>/` on the branch `ticket/<ticket id>`, made from the default branch of a clone shared by all tickets (`workspaces/repos/<owner>/<name>/`). The clone is made, or fetched, anonymously first, then with the requester's `user_token` (GitHub), never the computer's own git credentials; that fetch is also the requester's access check. An existing worktree is reused untouched. The session starts in the only repo's worktree, else in the ticket's folder, and its prompt lists what was checked out on which branch and what failed.
- Each poll, it removes the clean worktrees of tickets that are `completed` and whose result PRs the Coordinator has all recorded as merged (`pull_request_settled` events). Each session's events are also written to `~/.config/project-os/logs/sessions/<ticket id>/`, whether or not run logs are uploaded.
- If an unpicked ticket exists and fewer than max sessions are running: start a Claude Code session (e.g. `claude -p "<session-start instruction>"`), with the Coordinator MCP server configured.
- The Claude Code session claims the ticket itself (`ticket_claim`) and works it. The Watcher does not claim the ticket.
- One session, one ticket: the session ends at the ticket's terminal status, and the watcher picks up the next ticket on a later poll.
- If the claim fails (taken already), the session just ends.
- For recorded Watcher sessions, an admin can **Force stop** a running run in the dashboard. The Coordinator atomically stops the run and holds its ticket; the Watcher polls for that run's stop signal and kills the local agent. Delivery requires the Watcher to be online. Tickets on hold are not eligible for reassignment or automatic retry. **Continue ticket** or a new actionable follow-up in the ticket's Discord thread releases the hold and places the ticket again. Sandbox transcripts are uploaded only after exit, so they do not offer this control.

Daytona Workers don't need a watcher: the Coordinator starts a sandbox when it assigns a `daytona_pi` ticket, and the sandbox runs the same session-start instruction.

How it works (`packages/sandbox-daytona`, enabled by `DAYTONA_API_KEY`):

- A sandbox ticket is assigned to its own worker id, `<provider>-<ticketId>` (e.g. `daytona-<ticketId>`), so no Watcher ever sees it and `ticket_claim` admits only that sandbox.
- `handleInbound` calls `WorkerLauncher.launch` after assigning. The launcher creates an ephemeral sandbox, installs Pi (`@earendil-works/pi-coding-agent`), writes `~/.pi/agent/mcp.json` pointing at the Coordinator, and runs `pi --print` with the session-start prompt plus the worker id. Pi speaks streamable-HTTP MCP natively, so no bridge is needed. The sandbox is deleted when the session ends.
- The sandbox is in the cloud, so the MCP endpoint must be public: `DAYTONA_MCP_URL` (a tunnel to the Coordinator's `/mcp`), never `MCP_URL`. The LLM key is `OPENROUTER_API_KEY`, passed as sandbox env.
- Launch failures are logged, not raised. The ticket stays `assigned`, and the health sweep flags it as unpicked.

**Workers can (via MCP tools only):**
- Read the assigned Ticket + its events
- Append TicketEvents (status, comment, result, …)
- Update Ticket status / result
- **project_memory_read** / **project_memory_write** (scoped to the ticket’s project)
- **Never** post to Discord, email, or any channel themselves

---

## 3. Worker Interface (MCP)

### 3.1 Auth stance

Every caller of the Coordinator proves who it is with `Authorization: Bearer <token>`. Which token a route takes is one table, `ROUTE_POLICY` in `apps/coordinator/src/access.ts`, enforced by one guard that runs before every route. A route missing from the table needs a dashboard user, and a unit test fails until the route is listed.

| Caller | Token | Routes |
| --- | --- | --- |
| Registered device (personal or shared Worker) | Its device secret (§5.8); the Coordinator stores only the SHA-256 | `/mcp` |
| Sandbox session | A **sandbox token**: minted when the ticket goes to the sandbox pool, written into Pi's `mcp.json` through the session's env, valid for the provider's session timeout plus 5 minutes; only its SHA-256 is kept, in KV | `/mcp` |
| Web dashboard operator | A Better Auth session token from `/api/auth/sign-in/email` or Google sign-in. Its email must be on the allowlist (`ADMIN_EMAIL` plus `ADMIN_EMAILS`, or with `GOOGLE_ALLOWED_DOMAINS` set, `ADMIN_EMAIL` plus anyone at those domains) | `/projects*`, `/tickets*`, `/workers`, `/activity` |
| Channel Adapter (Discord, in-process or `apps/discord-gateway`) | `COORDINATOR_SERVICE_TOKEN`, compared in constant time | `/inbound`, `/commands`, `/prompts/answer` |
| Anyone | none | `/health`, `/api/auth/*`, `/sign-in/*`, `/connect/*`, `/workers/register` (the one-time code is the proof), `/watcher/install.sh` |

**MCP.** No token, an unknown one, or a dashboard or service token gets HTTP 401. A Worker, registered or sandboxed, acts only as its own worker id (`ticket_list_assigned`, `ticket_claim`, `worker_heartbeat`) and reaches only tickets assigned to it (`ticket_get`, `ticket_attachments`, `ticket_append_event`, `ticket_update_status`, `ticket_ask`, `user_token`). A sandbox worker id is `<provider>-<ticketId>`, easy to guess, so the token is what keeps one session out of another's ticket. `ticket_get_prompt` answers only for a question asked on such a ticket. Project-scoped tools (`project_memory_*`, `project_sources_list`) answer only in a project where the Worker holds an assigned, in-progress, or blocked ticket, and `project_memory_write` links only one of those tickets.

**HTTP API.** No token, or an unknown one, gets 401. A valid session for someone off the allowlist gets 403, and so does the wrong kind of token for the route. That includes a person's channel identity. Account linking creates one auth user per channel identity (§5.7), which can end up holding a session, but its placeholder email is never on the allowlist. The guard reads only the Bearer header, never cookies, so a cookie Better Auth leaves on the Coordinator's origin does not authenticate API calls. Admin identity in a `/commands` or `/prompts/answer` body is trusted because only a Channel Adapter can post there.

**Dashboard sign-in** runs on Better Auth in `packages/auth`, one instance per Coordinator process that also serves account linking. Email and password sign-in is on and sign-up is off. The Coordinator seeds the operator in `ADMIN_EMAIL` / `ADMIN_PASSWORD` at boot (Bun) or on the first `/api/auth` request (Workers). Sessions last 7 days and renew daily while in use. Google sign-in is a second Google client, `google-signin`, with identity scopes only. It needs Google configured, `PUBLIC_URL`, and `WEB_ORIGIN`:

```
dashboard /login → GET /sign-in/google (Coordinator: state cookies, redirect)
  → Google → /api/auth/callback/google-signin (Better Auth: user + session cookie)
  → /sign-in/done (cookie session → one-time token, stored hashed, 3 min)
  → <first WEB_ORIGIN>/login?ott=… → POST /api/auth/one-time-token/verify → Bearer token
```

Only allowlisted emails and channel identities can become users (a `create.before` hook), and Google must have verified the email. Emails are unique, and a Google sign-in whose verified email matches an existing user links to that user, so the seeded password operator can also sign in with Google. It also works in the other order. A Google user who later becomes `ADMIN_EMAIL` gets the password added on the next seed. Only a verified email links. `google-signin` is not a trusted provider. `github` is trusted, because GitHub never reports an email verified and `/connect` needs it. An account hook therefore refuses `google` and `github` accounts on anyone but a channel identity, so a GitHub account claiming an operator's email can't take the operator over.

**Fail closed.** The Coordinator refuses to start without `BETTER_AUTH_SECRET` and `COORDINATOR_SERVICE_TOKEN`, and so does `alchemy deploy`.

### 3.1a Assignment model: pull

- Coordinator creates the ticket and sets `status = assigned` plus `worker_id` (or just `worker_type` if any worker of that type may take it).
- "Assigned but not picked" = `status = assigned` and `started_at` empty.
- Worker, on session start, lists those tickets and claims one. The claim is an atomic `assigned → in_progress` transition, so two Workers cannot take the same ticket.
- **One session, one ticket.** A Worker session claims exactly one ticket and ends when that ticket reaches a terminal status. New work means a new session.
- Coordinator follow-ups are just `follow_up` TicketEvents; the Worker sees them by re-reading the ticket (`ticket_get`). The Coordinator never calls into the Worker.

### 3.2 MCP Server (owned by Coordinator)

Workers talk to Project Memory and Tickets **only** through MCP tools. No direct channel tools are exposed.

**Ticket tools**
- `ticket_list_assigned` — tickets with `status = assigned` for this `worker_id` (or its `worker_type`), oldest first
- `ticket_claim` — atomic `assigned → in_progress`, sets `worker_id` + `started_at`; fails if already claimed
- `ticket_get` — current ticket + recent events
- `ticket_attachments` — files people sent on the ticket (Discord attachments), each with a download link. At intake the Coordinator copies each file (Discord's CDN only, up to 100 MB, streamed) into the `AssetStore` and marks it `stored` on the `created` / `follow_up` event payload; a stored file gets a signed `GET /assets/<ticketId>/<attachmentId>/<name>?exp&sig` link (1 hour, HMAC-SHA-256, plain GET) that outlives the Discord message. A file that wasn't copied (other host, too big, copy failed) gets a fresh CDN link read from the message; if that message is gone the entry has `url: null`
- `worker_heartbeat` — Worker (watcher or session) reports it is alive: `worker_id`, `worker_type`, current `ticket_id` if any
- `ticket_append_event` — status_update | comment | result | error. Only the Coordinator writes `created` and `follow_up`, whose sender `user_token` acts for
- `ticket_update_status` — open | assigned | in_progress | blocked | completed | failed | cancelled. For `blocked` the Worker passes `reason` (what it needs from the people on the ticket): it is kept as a `status_update` event, and the Coordinator shortens it with an LLM turn and posts it in the ticket's thread (the Worker's exact words if the turn fails; a generic line if there are none). The message always adds `Acting as <person>`: the author of the ticket's latest message, the person `user_token` acts for, so a blocked access can be traced
- `ticket_ask` — ask the people behind a ticket to approve (Approve / Deny) or pick one of 2–25 options. The Coordinator posts it in the ticket's thread with buttons (a select menu past 5 options); the click comes back through the adapter (`POST /prompts/answer`) and lands on the ticket as a `follow_up` event
- `ticket_get_prompt` — a prompt's status and, once clicked, the option picked and by whom

**Account tools**
- `user_token` — OAuth access token (`google` | `github` | `clickup`) of the person behind the ticket's latest message (§5.7)

**Memory tools**
- `project_memory_read` — read project memory / context (pass project_id)
- `project_memory_write` — create MemoryEntry (auto-linked to ticket_id when present)
- `project_memory_search` — optional, later

**Deployment**
- Preferred early version: MCP server lives **inside** the Coordinator Service (same deploy unit)
- Later option: thin MCP sidecar

---

## 4. Core Data Model

### Org (lightweight)

```text
Org
  id
  name
  created_at
```

### Project

```text
Project
  id
  org_id
  name
  slug                          // optional
  custom_instructions           // markdown / system prompt
  default_response_channel_id   // FK → ProjectSource (usually Discord)
  status                        // active | archived | deleted
  created_by
  created_at
  updated_at
```

### ProjectSource

```text
ProjectSource
  id
  project_id

  type                    // discord_channel | email_address | clickup_list |
                          // google_drive_folder | github_repo | ...

  external_id             // Discord snowflake, email address, ClickUp list id,
                          // Drive folder id, repo full name, etc.

  name                    // display name
  alias                   // what it is for (e.g. design-docs); unique per project
  description             // optional extra context for agents and people
  direction               // inbound | outbound | both

  is_default_response     // boolean – at most one true per project
  config                  // JSON – type-specific settings

  status                  // active | disabled
  connected_by
  created_at
  updated_at
```

**Constraints**
- `(type, external_id)` unique — especially critical for `discord_channel` (enforces 1:1)
- At most one `is_default_response = true` per project

### MemoryEntry

```text
MemoryEntry
  id
  project_id
  ticket_id               // optional – linked when written in the context of a ticket
  type                    // email_summary | manual | status_update |
                          // worker_result | worker_note | note | ...

  title
  content
  source_metadata         // JSON (email headers, Discord message id, ticket id,
                          //       worker_id, progress %, …)

  created_by              // nullable (user | worker | system)
  created_at
```

### Ticket  (the central work item)

```text
Ticket
  id
  project_id
  coordinator_session_id  // optional link to Pi Durable conversation

  status                  // open | assigned | in_progress | blocked |
                          // completed | failed | cancelled

  title                   // short summary
  intent                  // from Jev
  input_summary           // what was asked
  priority                // optional

  worker_type             // daytona_pi | local | ...
  worker_id               // which worker instance is assigned (if known)
  worker_endpoint         // unused under pull model; kept for a possible push mode later

  result                  // JSON – structured final result (when completed)
  error

  created_by              // coordinator / system
  created_at
  assigned_at
  started_at
  last_activity_at        // bumped on every event / status change
  completed_at
  updated_at
```

### TicketEvent  (conversation + status log on the ticket)

```text
TicketEvent
  id
  ticket_id

  type                    // created | assigned | status_update | comment |
                          // follow_up | result | error | system

  actor                   // coordinator | worker | system
  actor_id                // optional

  body                    // human-readable message or status text
  payload                 // JSON – structured data (progress %, step, artifacts, …)

  created_at
```

This is the internal chat / activity stream of the ticket. Coordinator and Worker both append events here (Worker via MCP `ticket_append_event`).

### Worker  (registry + health)

```text
Worker
  id                      // worker_id, e.g. joel-local-claude, local-<uuid> for personal
  worker_type             // daytona_pi | local | ...
  owner_channel_type      // personal Workers: whose tickets they serve (null = shared)
  owner_id                //   e.g. discord + the Discord user id
  name                    // personal Workers: label, defaults to the hostname
  secret_hash             // personal Workers: SHA-256 of the Bearer secret (never returned)
  status                  // online | offline (derived from last_seen_at)
  current_ticket_id       // optional
  last_seen_at            // updated by worker_heartbeat
  created_at
```

Ticket also gets `last_activity_at` (updated on every TicketEvent and status change), so the Coordinator can check tickets by time.

### User

```text
User
  id
  email
  name
  role                    // admin | member
  org_id
  created_at
```

---

## 5. Key Runtime Flows

### 5.1 Normal Discord message → Ticket

```
Discord message in a project channel
        ↓
Discord Adapter → Coordinator (normalized message)
        ↓
Coordinator
  • Lookup ProjectSource by channel id → Project
  • Load context + memory
  • Jev classifies intent
  • Create Ticket (status = open)
  • Assign to Worker (status = assigned, worker_id / worker_type)
  • Append TicketEvent: created + assigned
        ↓
Worker session starts (MCP client)
  • ticket_list_assigned → finds the assigned, unpicked ticket
  • ticket_claim → in_progress
  • ticket_get
  • project_memory_read as needed
  • Works the ticket
  • ticket_append_event (status_update, comment, …)
  • project_memory_write (notes, findings; linked to ticket_id)
  • ticket_append_event (result) + ticket_update_status → completed
        ↓
Coordinator
  • Sees completion (via event or poll)
  • Builds customer-facing reply
  • Instructs Discord Adapter to post reply
```

### 5.2 Long-running ticket with follow-ups

```
Ticket is in_progress
        ↓
Coordinator appends TicketEvent (follow_up / “what’s the status?”)
        ↓
Worker sees it on its next ticket_get and responds with ticket_append_event (status_update + payload)
        ↓
Coordinator may:
  • Write a progress note to Project Memory
  • Post a curated progress update to the channel
  • Ask another follow-up on the ticket
        ↓
Worker eventually posts result event → Ticket completed
        ↓
Coordinator posts final reply to channel
```

### 5.3 Email message

```
Inbound email
        ↓
Email Adapter → Coordinator
        ↓
Coordinator resolves project → creates Ticket → marks it assigned → Worker pulls it
        ↓
… same ticket lifecycle …
        ↓
Coordinator posts summary to the project’s default_response_channel
```

### 5.4 Admin configuration (Discord)

```
Admin message in the dedicated Admin channel
        ↓
Coordinator authenticates admin
        ↓
Parses intent (create project, add source, set default channel,
              “status of ticket X”, …)
        ↓
Mutates Project Memory  or  reads Ticket / TicketEvents
        ↓
Confirms back in the Admin channel
```

### 5.5 Coordinator health checks (ticket time + worker health)

The Coordinator runs a sweep on a timer (e.g. every minute). Thresholds are config, defaults below.

```
Every minute, Coordinator checks:

Workers
  • last_seen_at older than 15 min (3 missed watcher polls) → mark Worker offline

Tickets in `open` with no worker (queued: nothing had room when they came in)
  • oldest first: requester's own device, a free shared device, or a sandbox with room
      → assign (and launch a sandbox); otherwise leave queued for the next sweep

Tickets in `assigned`
  • assigned Worker offline, or not picked after 30 min
      → append system event, reassign (another worker of same type) or flag to admin

Tickets in `in_progress`
  • no activity for 15 min → append follow_up ("status?")
  • no activity for 30 min, or Worker offline
      → mark failed (or back to `assigned` for a retry, max N retries)
      → post a curated note to the channel if the requester is waiting
```

- Watcher calls `worker_heartbeat` every poll (5 min), even when idle.
- An active Claude Code session calls `worker_heartbeat` with its `ticket_id` while working; any ticket event also bumps `last_activity_at`.
- Health state is visible in the admin channel ("worker status", "stuck tickets") and the Web UI.

### 5.6 POC deployment: local Docker Compose

Everything runs on one machine in one Compose network, with no public endpoints. The Coordinator still requires credentials from every caller (§3.1).

```
docker compose
  ├─ coordinator      Coordinator Service + MCP server + Web UI API
  ├─ db               database for Project Memory, Tickets, Workers
  ├─ channel-discord  Discord bot (outbound connection to Discord), hosted inside coordinator on Bun
  ├─ channel-email    optional / stub for POC (e.g. local SMTP catcher)

host (outside Compose)
  └─ watcher          Local Watcher + Claude Code, using the host's
                      Claude Code login; talks to the coordinator's
                      published port (e.g. http://localhost:PORT/mcp)
```

- The watcher runs on the host (decided), so Claude Code uses the host's existing login and local repos. It reaches MCP through the coordinator's published port.
- `local` via the watcher is the first Worker type; `daytona_pi` is opt-in via `DAYTONA_API_KEY` (see the Daytona Workers note above).

### 5.7 Per-person Google and GitHub access

Workers read Drive and GitHub with the token of the person who asked, never a shared bot credential, so Google's and GitHub's own permissions decide what a Worker can reach. Account linking runs on [Better Auth](https://www.better-auth.com) (`packages/auth`), behind the `UserConnections` port.

```text
/connect provider:google           (Discord, any server channel; ephemeral reply)
  → Coordinator: auth user for (discord, user id), one-time link, 10 min
  → browser: GET /connect/:token (confirm page), POST → session for that user → Better Auth link-social
  → provider consent               → GET /api/auth/callback/google
  → Better Auth stores the account (tokens encrypted)  → /connect/done
```

- **Whose token.** `user_token(ticket_id, provider)` resolves the sender of the ticket's latest `created` or `follow_up` event. A follow-up from someone else switches to their own token (Joel, 2026-11-06).
- **Passed to Workers.** The tool returns the access token itself, so `gh`, `git` and the Drive API work directly (Joel, 2026-11-06). Workers must not store or print it.
- **Only while worked.** `user_token` and the credential proxy issue a token only while the ticket is `assigned`, `in_progress` or `blocked`. Once it is finished, its Worker gets `WorkerUnauthorized` but can still read and comment on the ticket.
- **Not linked.** The tool fails `NotConnected` and the Coordinator asks the person in the ticket's thread (else the project channel) to `/connect` and reply (once a day per ticket); the Worker sets the ticket `blocked`, and their reply in the thread resumes it.
- **Refresh.** Better Auth refreshes an access token that has under 5 s left before returning it. A failed refresh reads as `NotConnected` (link again).
- **Storage.** Better Auth's `user` / `account` / `session` / `verification` tables, tokens encrypted with `BETTER_AUTH_SECRET`. An auth user is either a dashboard operator (§3.1) or one channel identity, whose email is a placeholder (`discord-<id>@people.project-os.invalid`) that is never on the dashboard allowlist.
- **Providers.** Google: OAuth web client, `drive.readonly`, offline access. In Testing mode, refresh tokens last 7 days, so people re-link weekly until the app is verified (accepted, Joel, 2026-11-06). GitHub: a GitHub App's user tokens (8 h, refreshable), limited to repos the app is installed on and the person can access.
- **Commands.** `/connect`, `/disconnect`, `/connections`.

### 5.8 Personal Workers (`/register-worker`)

A developer can make their own computer their Worker, like linking an account. It serves only them; everyone else, and they too while it is offline, get the shared cloud Worker (Daytona).

```text
/register-worker [name]            (Discord, any server channel; ephemeral reply)
  → Coordinator: one-time code for (discord, user id), 10 min, only its hash kept in KV
  → reply: bun install -g @project-os/watcher && project-os-watcher register <code> --server <PUBLIC_URL>
  → Watcher: POST /workers/register {token, hostname}
  → Coordinator: Worker local-<uuid>, owner = that user, secret (hash stored)
  → Watcher saves ~/.config/project-os/watcher.json (0600) and starts polling /mcp with the secret
```

- **Command shape.** `bun install -g` can't pass arguments to the installed program, so the line installs, then runs `project-os-watcher register`, which keeps running. Later starts are just `project-os-watcher`. `WATCHER_INSTALL_COMMAND` changes the install half (the package isn't on npm yet).
- **Shared devices.** `/register-worker shared:True` (admin channel, `ADMIN_USER_IDS` only) issues the same kind of code, marked shared. Redeeming it makes Worker `shared-<uuid>` with no owner. `/workers shared:True` lists them and `/unregister-worker shared:True worker:<name>` removes one; `/workers` shows them to everyone below their own devices. The dashboard sidebar lists Workers grouped as Shared pool, Personal and Sandbox sessions.
- **Routing** (`placeOrQueue`, the Placement module). For a new ticket: (1) the requester's personal Workers that heartbeat within `HEALTH_WORKER_STALE_MIN`, most recently seen first; (2) an online shared Worker holding fewer than `SHARED_WORKER_MAX_TICKETS` (default 1) assigned or in-progress tickets, least loaded first; (3) the first Sandbox Pool provider with room (§ cloud sandbox workers), which is launched. Registered devices are pull-model, so nothing is launched for (1) and (2). Capacity is read, then acted on, with no lock, so after assigning Placement counts the load on that device or provider again; a ticket that took the slot last and is now over the cap goes back to Queued. A sandbox launch that fails (`LaunchFailed`) sends the ticket back to Queued too and revokes its token.
- **Queued.** With none of them free the ticket stays `open` with no worker, gets a `system` event `{kind: "queued"}`, and its thread is told it's queued. Each health sweep then tries the queued tickets oldest first with the same routing, using the requester stored on the ticket (`tickets.requester`), and reports `{kind: "assigned"}`. A ticket that stays Queued, or is sent back by the sweep's own retry, writes no new event.
- **Whose ticket.** The requester is the sender of the message that created the ticket. Follow-ups by others stay on the same Worker.
- **Claude Code's MCP config** carries the secret as an `Authorization` header, written to `~/.config/project-os/mcp.json` (0600) so it never appears in the process list.
- **Commands.** `/register-worker [name]`, `/workers` (yours, online or offline), `/unregister-worker worker:<name or id>` (deletes it; its secret stops working). All private, server only, behind the member role gate.
- **Not handled yet.** A ticket assigned to a registered Worker that then goes offline stays `assigned` for the health sweep to flag; it is not moved elsewhere. Nobody is told when a queued ticket finally gets a worker; the Worker's own updates are the first sign.

---

## 6. API Surface

### For Web UI / Admin (HTTP)

- `GET/POST /projects`
- `GET/PATCH /projects/:id`
- `POST /projects/:id/sources`
- `DELETE /projects/:id/sources/:sourceId`
- `PATCH /projects/:id/sources/:sourceId`
- `GET /projects/:id/memory`
- `POST /projects/:id/memory`
- `GET /projects/:id/tickets`
- `GET /tickets/:id` (+ events)
- `GET /workers` (online/offline derived from `lastSeenAt`)
- `POST /workers/register` (Watcher trades a `/register-worker` code for its credentials, §5.8)
- `GET /activity?since=` (tickets changed and events appended since a time, plus workers; polled by the dashboard's live system map)
- Settings endpoints as needed

### For Workers (MCP only)

| Tool | Purpose |
|------|---------|
| `ticket_list_assigned` | Tickets assigned to this worker but not yet picked up |
| `ticket_claim` | Atomically take an assigned ticket (→ in_progress) |
| `ticket_get` | Full ticket + recent events |
| `ticket_attachments` | Files sent on the ticket, with fresh download links |
| `worker_heartbeat` | Report Worker alive (+ current ticket) |
| `ticket_append_event` | Append status_update, comment, result or error |
| `ticket_update_status` | Update ticket status |
| `ticket_ask` | Ask for approval or a multiple choice pick (Discord buttons) |
| `ticket_get_prompt` | Read the answer to a `ticket_ask` |
| `project_memory_read` | Read project memory / context |
| `project_sources_list` | List the project's sources (alias, description, link) |
| `project_memory_write` | Write MemoryEntry (optionally linked to ticket) |
| `project_memory_search` | Optional, later |
| `user_token` | The latest message author's own Google / GitHub / ClickUp token (§5.7) |

Every MCP call carries a Bearer token, either a registered device's secret or a sandbox session's token (§3.1).

### Internal (used by agent loop)

- Resolve channel → project
- Load full project context
- Create / assign tickets
- Append and read TicketEvents
- Write memory entries
- Orchestrate long-running tickets

---

## 7. Open / Deferred Items

- Coordinator stack: TypeScript + Effect + Elysia + Drizzle; Cloudflare (Workers, D1, KV) as target, local Bun/SQLite for POC (§8)
- Admin Discord actions still trust the Discord user ids in `ADMIN_USER_IDS`; the Coordinator trusts the adapter that forwards them (§3.1)
- Scoping project memory and sources tools to the calling Worker's projects
- Moving a personal Worker's ticket to the cloud Worker when the device goes offline mid-ticket
- Publishing `@project-os/watcher` to npm (it depends on workspace packages)
- Detailed JSON schemas for TicketEvent.payload and Ticket.result
- ClickUp source connector (shape ready in ProjectSource); Drive and GitHub are reached with each person's own token (§5.7)
- Multi-org / multi-tenant hardening
- Observability and audit log
- Exact health thresholds and retry limit
- Network setup beyond the local Compose POC (VPN / tunnel / public MCP URL)
- How a Worker notices Coordinator follow-ups while busy (re-read `ticket_get` between steps)
- Push assignment as a later option (would use `worker_endpoint`)

---

## 8. Monorepo Layout & Provider Architecture

### 8.1 Targets

| Target | Runtime | Database | KV | Timers | Use |
|--------|---------|----------|----|--------|-----|
| **Cloudflare** (production target) | Cloudflare Workers | D1 via Drizzle | Workers KV | Cron Triggers | Real deployment |
| **Local** (POC first) | Bun in Docker Compose | SQLite via Drizzle (`bun:sqlite`) | in-memory / SQLite table | `setInterval` | Local test |

D1 is SQLite, so both targets share **one Drizzle SQLite schema and one set of migrations**. Other providers (Postgres, Redis, another host) plug in by implementing the same interfaces.

### 8.2 Clean architecture: ports and adapters

```
            ┌─────────────────────────────────────────────┐
            │  domain        entities, rules, errors      │  no I/O, no provider imports
            ├─────────────────────────────────────────────┤
            │  application   use cases + PORTS            │  depends on domain only
            │                (interfaces)                 │
            └──────────────▲──────────────────────────────┘
                           │ implements
    ┌──────────────────────┼───────────────────────────┐
    │ infra-cloudflare     │ infra-local     │ infra-x │  adapters per provider
    │ D1 · KV · Cron · DO  │ bun:sqlite ·    │ (later) │
    │                      │ memory · timer  │         │
    └──────────────────────┴─────────────────┴─────────┘
                           ▲ wired by
            ┌──────────────┴──────────────────────────────┐
            │  apps/*        composition roots            │  pick a provider Layer per target
            │  main.cloudflare.ts · main.bun.ts           │
            └─────────────────────────────────────────────┘
```

Dependencies only point inward. Ports are Effect `Context.Service`s, and each provider package exports a `Layer` that implements them. Switching provider means switching the Layer in the entry file. Use cases don't change.

**Ports (in `packages/core/src/application/ports`)**

| Port | Purpose | Cloudflare | Local |
|------|---------|------------|-------|
| `TicketRepository` | tickets + events, atomic claim | D1 | bun:sqlite |
| `ProjectRepository` / `ProjectSourceRepository` | projects, channel → project | D1 | bun:sqlite |
| `MemoryRepository` | MemoryEntry read/write/search | D1 (+ FTS later) | bun:sqlite |
| `WorkerRepository` | registry + heartbeat | D1 | bun:sqlite |
| `KeyValueStore` | cache, dedupe of inbound messages, short-lived state | Workers KV | in-memory / SQLite |
| `ChannelGateway` | send reply instruction to an adapter | HTTP / service binding | HTTP |
| `Scheduler` | run the health sweep every minute | Cron Trigger | `setInterval` |
| `IntentClassifier` | Jev intent classification (§8.6) | pi-ai `classify` → OpenRouter (or Workers AI) | pi-ai `classify` → OpenRouter |
| `AgentRuntime` | Pi Durable conversation: reply composition, admin dialogue | Harness in a Durable Object (DO SQLite storage) | Harness in-process (SQLite file storage) |
| `Sidekick` | tool-only turns on a ticket: read-only Drive and GitHub tools, acting as the requester (§8.6) | Same Harness as `AgentRuntime` | Same Harness as `AgentRuntime` |
| `WorkerLauncher` | start a Daytona sandbox for `daytona_pi` tickets | Daytona API | Daytona API when `DAYTONA_API_KEY` is set, else no-op |
| `UserConnections` | per-person Google / GitHub / ClickUp links + their tokens (§5.7) | Better Auth on D1 | Better Auth on bun:sqlite (`packages/auth`) |
| `AssetStore` | files people attach, copied at intake; signed download links | off until an R2 bucket is bound | files under `ASSET_DIR` |
| `Clock` / `IdGenerator` | testable time + ids | shared default | shared default |

Repository ports are defined per aggregate rather than as a generic `Db`, so a non-SQL provider can implement them too.

### 8.3 Folder structure

```
project-os/
├─ apps/                               # composition roots + transport only
│  ├─ coordinator/
│  │  ├─ src/
│  │  │  ├─ http/                      # Elysia routes: /inbound, Web UI API (§6)
│  │  │  ├─ mcp/                       # MCP server, tools → use cases
│  │  │  ├─ app.ts                     # builds the Elysia app from a provider Layer
│  │  │  ├─ assembly.ts                # adapters → app + recurring jobs; all shared wiring
│  │  │  ├─ deploy-env.ts              # settings the Cloudflare deploy binds (tested for parity)
│  │  │  ├─ main.cloudflare.ts         # picks Worker adapters; fetch + scheduled handlers, DO export
│  │  │  └─ main.bun.ts                # picks host adapters; listen, startJobs, shutdown
│  │  └─ Dockerfile                    # local target (oven/bun)
│  ├─ discord-gateway/                 # runs channel-discord alone (split deployment)
│  ├─ watcher/                         # host-run Bun CLI
│  │  └─ src/{config,poll,spawn,main}.ts
│  └─ web/                             # Web UI; worker.ts proxies /api/* on Cloudflare
│
├─ packages/
│  ├─ channel-discord/                 # Discord gateway client + reply endpoint, hosted by coordinator
│  ├─ channel-email/                   # stub for POC
│  ├─ core/                            # domain + application, provider-free
│  │  └─ src/
│  │     ├─ domain/                    # one domain module per entity
│  │     │  ├─ project/
│  │     │  ├─ project-source/
│  │     │  ├─ memory/
│  │     │  ├─ ticket/                 # Ticket, TicketEvent, status machine
│  │     │  ├─ worker/
│  │     │  └─ user/
│  │     │     # each: entity.ts · errors.ts (Data.TaggedError) · index.ts
│  │     └─ application/
│  │        ├─ ports/                  # interfaces from §8.2
│  │        └─ use-cases/              # handle-inbound, create-ticket, claim-ticket,
│  │                                   # append-event, health-sweep, admin-command, ...
│  ├─ contracts/                       # wire types: inbound message, reply
│  │                                   # instruction, MCP tool schemas, enums
│  ├─ db-sqlite/                       # shared Drizzle SQLite schema + migrations
│  │  ├─ src/schema/                   # one file per table
│  │  ├─ src/repositories/             # Drizzle repos, take any SQLite Drizzle db
│  │  └─ migrations/
│  ├─ infra-cloudflare/                # Layer: D1 db, KV, Cron, DO AgentRuntime
│  ├─ infra-local/                     # Layer: bun:sqlite db, memory KV, timer
│  ├─ auth/                            # Better Auth: dashboard sign-in, UserConnections Layer, /connect
│  ├─ system-prompts/                  # every LLM prompt: Worker session start, Coordinator,
│  │                                   # Sidekick, Channel Digest, Jev criteria
│  └─ testing/                         # in-memory fakes of every port
│
├─ libs/
│  └─ config/                          # env parsing per target
│
├─ docker-compose.yml                  # local target
├─ package.json · bun.lock · vite.config.ts · tsconfig.base.json · alchemy.run.ts (Cloudflare IaC)
├─ apps/site/ (product site + docs) · docs/ (ADRs, agent guides) · CONTEXT.md
```

`infra-cloudflare` and `infra-local` both reuse `db-sqlite/repositories`. They differ only in how the Drizzle db is created (`drizzle-orm/d1` vs `drizzle-orm/bun-sqlite`). A Postgres provider would add `db-postgres` + `infra-<host>`.

### 8.4 Dependency rules

| Package | May depend on |
|---------|---------------|
| `packages/core` | `packages/contracts`, `effect` only. **No** Drizzle, Cloudflare, Bun, or Elysia imports |
| `packages/db-sqlite` | `core` (ports), `drizzle-orm` |
| `packages/infra-*` | `core`, `db-sqlite`, its provider SDK |
| `packages/auth` | `core`, `contracts`, `db-sqlite`, `better-auth` |
| `packages/testing` | `core` |
| `apps/coordinator` | everything above; picks one `infra-*` per entry file |
| `packages/channel-*`, `apps/discord-gateway`, `apps/watcher` | `contracts`, `libs/config` only (the gateway also uses `channel-discord`) |

Enforce these with lint import rules in the Vite+ config.

### 8.5 Notes and conflicts

- **Conflicts with `CONTEXT.md`:** it says each domain module colocates its own Drizzle schema. Clean architecture moves the schema out of `core` into `db-sqlite`, so `core` stays provider-free. `CONTEXT.md` needs updating when we start coding. The `Db` service there becomes an infra detail behind the repository ports.
- **HTTP framework: Elysia.** Native on Bun. On Workers it uses the experimental `CloudflareAdapter` (`elysia/adapter/cloudflare-worker`) and needs `.compile()` and `compatibility_date >= 2025-06-01`. On Workers, the static plugin, `Elysia.file`, and OpenAPI type generation don't work (no `fs`). Serve static files with Workers static assets (the dashboard does, see `alchemy.run.ts`).
- **Discord adapter: long-running gateway process (Hermes model).** Hermes Agent's messaging gateway is a single background process that opens an *outbound* Discord Gateway WebSocket. It needs no public URL or inbound port, which is why it looks "webhook-free". HTTP interactions alone can't be used, because they only deliver slash commands and buttons, not ordinary channel messages. So `channel-discord` holds the gateway connection and calls the coordinator over HTTP. On the Bun target the coordinator hosts it in the same process (its reply endpoint binds loopback on a free port, since it can post as the bot). Where the coordinator can't hold a socket, `channel-discord` runs alone as `apps/discord-gateway`. Locally it runs in Compose. On the Cloudflare target, it either runs anywhere that allows a long-running process (a small VM, Fly, a Cloudflare Container) or lives in a Durable Object that keeps the outbound WebSocket open (that DO can't hibernate, so it's always billed). The coordinator itself stays a normal Worker either way.
- **Agent runtime:** see §8.6.
- **Atomic claim:** `ticket_claim` is a single conditional `UPDATE … WHERE status = 'assigned'`, which works the same on D1 and bun:sqlite.
- **Tooling:** Bun is the package manager (workspaces in the root `package.json`) and the local runtime (Docker images on `oven/bun`, watcher on the host). Vite+ (`vp`) handles task running and caching, build, test (Vitest), lint, and format, replacing Turborepo. Alchemy v2 (`alchemy.run.ts`, an Effect program) declares the Cloudflare resources and handles Cloudflare dev and deploy; see `apps/site/guide/deployment.md`.
- The v1.1 throwaway `Task` entity in `CONTEXT.md` is no longer needed once `ticket/` exists.

### 8.6 Pi Durable + Jev

**Pi Durable** ([`@earendil-works/pi-durable`](https://github.com/earendil-works/pi/tree/main/packages/durable), experimental, API changes between releases) is the Coordinator's agent loop. It is a durable harness: conversations, model turns, tool calls, and its own tasks are committed to storage before anything is shown, so a crashed process resumes where it stopped.

- One Pi conversation per Project (the root conversation per project, or one per channel thread later). Inputs are submitted with `requestId = externalId`, so a re-delivered Discord message is not answered twice.
- Pi's job in the POC is narrow: compose the curated channel reply from a finished ticket, and run the admin-channel dialogue. It does **not** execute the work; Workers do.
- Coordinator actions are exposed to Pi as extension tools that call core use cases (`create_ticket`, `ticket_status`, `create_project`, `add_source`, …). Pi never gets channel tools; replies go out through `ChannelGateway`. `create_project` asking the Coordinator to create the project's channel is not a channel tool: the Coordinator still owns the adapter call, and Pi never posts.
- Storage: local target uses Pi's SQLite storage on a file next to the app database; Cloudflare uses `openDurableObjectSqliteStorage` inside a Durable Object, waking via `onWake` + alarms.
- Models come from `@earendil-works/pi-ai` with the OpenRouter provider (`OPENROUTER_API_KEY`). The chat model id is config.

**Jev** (TypeSafe's System One decision model) is the classifier. It returns a typed choice with probabilities and confidence, not free text. It is called through pi-ai's `models.classify()` on the OpenRouter provider (OpenRouter serves TypeSafe's System One protocol; it is not a chat-completions model).

- Pin a version (`typesafe/jev-1.14` on OpenRouter), not `~typesafe/jev-latest`.
- One request per inbound message, all questions evaluated together:
  - `intent` (choice): `new_request`, `follow_up` (on an open ticket), `status_question`, `remember`, `admin_command`, `chit_chat`, `none`
  - `worker_type` (choice): `local`, … (only meaningful for `new_request`)
  - `executor` (choice): `worker` (needs the whole repo pulled, tests run, or a script run; also anything that changes code, or is unclear) or `sidekick` (read-only tool calls: list Google Drive files, read a GitHub repo's status, history, pipelines or releases). Only meaningful for `new_request`. Below 0.7 confidence it counts as `worker`, because a Worker can do both.
- The option sets live in code; Jev only chooses between them. Below a confidence threshold (config, start at 0.5) the Coordinator asks a clarifying question instead of creating a ticket.
- Keep counting, arithmetic, and date logic in code, not in Jev questions.
- On Cloudflare, Jev is also available on Workers AI (`typesafe/jev-1.14.0`) through the same `IntentClassifier` port.

**Sidekick.** A `new_request` whose `executor` is `sidekick` never reaches a Worker. The Coordinator still creates the Ticket (so the event log and web UI show it) and assigns it to worker id `sidekick`, which the Watcher never lists. It then runs one Pi conversation, `sidekick:<ticketId>`, on the same Harness as `AgentRuntime`, and finishes the ticket in the same request: `result` event, `completed`, answer posted in the ticket's thread.

- Tools are read-only: `drive_list`, and `github_get` limited to `GET /repos/`, `/orgs/`, `/users/` and `/search/`. There is no shell and no checkout.
- Every call uses the token of whoever wrote the ticket's latest message (the same lookup as `user_token`), so the provider's own permissions apply. If they have not linked the account, the tool says so and the Coordinator asks them to `/connect`.
- A message in a finished Sidekick ticket's thread goes back to the same conversation as a follow-up, not to the closed-ticket reply.
- A request the Sidekick cannot do (it needs the repo, tests or a script) gets a plain answer saying so; it is not handed to a Worker automatically.

Flow: inbound → `IntentClassifier` (Jev) → use case decides (create/assign ticket, append follow_up, answer status, route to admin) → on completion `AgentRuntime` (Pi) composes the reply → `ChannelGateway`.

---

## 9. Migration Note

v1.1 was a single Durable Object agent that both planned and executed tools.  
v2.x separates concerns and adopts a **ticket-driven** internal process with MCP:

- Coordinator creates tickets and owns channel communication
- Workers work tickets through MCP tools (`ticket_*`, `project_memory_*`), share Project Memory, and communicate only via the ticket
- Project Memory is the durable project brain
- Channels are pure adapters
- Workers pull assigned tickets on session start
- Every caller authenticates: Workers by device secret or sandbox token, the dashboard by session, Channel Adapters by service token

This mirrors how real teams use tickets: the coordinator creates work, assigns it, follows up on the ticket, and only surfaces curated updates to the customer/channel.
