---
"@project-os/coordinator": patch
"@project-os/core": patch
"@project-os/contracts": patch
"@project-os/db-sqlite": patch
---

The PR merge check reads only the few completed tickets that are due, not every completed ticket each minute, so it stays within D1's per-invocation query limit. Each open PR is checked after 1, 2, 4… minutes, up to hourly, and a PR closed without merging is no longer polled. Adds a migration that enrolls already completed tickets with a PR.
