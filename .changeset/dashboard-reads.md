---
"@project-os/core": patch
"@project-os/db-sqlite": patch
"@project-os/coordinator": patch
---

The activity feed, project ticket list and worker page read only the tickets they show, through new indexes on `tickets.updated_at`, `tickets (worker_id, created_at)` and `ticket_events.created_at`. A migration adds the indexes.
