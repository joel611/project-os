---
"@project-os/contracts": patch
"@project-os/core": patch
"@project-os/coordinator": patch
"@project-os/web": patch
---

`GET /tickets/:id/runs/:runId` takes `?from=<chunk>` and returns `fromSeq` with the events of the chunks from there on. The ticket page fetches only new chunks while a run is live, and a full read fetches chunks from file storage eight at a time.
