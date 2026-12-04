---
"@project-os/contracts": minor
"@project-os/core": minor
"@project-os/coordinator": minor
"@project-os/web": minor
---

Add the Knowledge Base maintainer, off by default. A project turns it on in Settings; the per-minute Cron job then files new Project Memory entries into pages with an LLM (ingest) and, when idle, checks the pages weekly for contradictions, stale claims and missing pages (lint). The model starts from the glossary and the list of pages, and reads only the pages it asks for. Existing memory is picked up oldest first, so enabling it is also the backfill. New pages land at once; rewrites of existing pages wait on the Knowledge page for an admin. Memory entries are never changed. A failed model call keeps the entries unread and retries after 15 minutes. `KB_MAINTAIN_MODEL` sets the model, else `DEFAULT_MODEL`.
