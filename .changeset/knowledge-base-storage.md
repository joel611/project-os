---
"@project-os/contracts": minor
"@project-os/coordinator": minor
---

Add the per-project Knowledge Base: interlinked markdown pages (`kb_pages`, links parsed from `[[slug]]`) kept beside Project Memory, which stays the raw feed. Edits are saved as change batches with per-page revisions: a batch that only adds pages applies at once, one that rewrites a page waits as `proposed`, and a batch can be accepted, rejected or reverted as a whole (reverting is refused when a page was edited again since). Workers get four MCP tools, `kb_index`, `kb_read`, `kb_search` and `kb_propose`, in the same project scope as memory, and the built-in memory skill teaches them. Adds the `kb_pages`, `kb_links`, `kb_changes`, `kb_page_revisions` and `kb_log` tables (migration `knowledge_base`). No dashboard yet.
