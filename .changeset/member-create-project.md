---
"@project-os/contracts": minor
"@project-os/coordinator": minor
"@project-os/web": minor
---

Members can create a project from the dashboard. The new **New project** page takes a name, optional custom instructions and a "Create Discord channel" box; when ticked, the Coordinator creates the channel and links it as the reply channel, the same as `/project-create`. The `member` role now also grants `project:read`, `project:create` and `source:create`, so members see every project, open its page and settings, and add sources. Changing a project or its sources stays admin-only. `POST /projects` no longer takes `orgId` (the Coordinator fills it in), takes `createChannel`, and answers `{ project, source, channelError }`.
