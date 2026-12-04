---
"@project-os/contracts": minor
"@project-os/coordinator": minor
"@project-os/web": minor
---

Add the Knowledge page to the dashboard (admins only): one full-width page per project, opened from the project header, with Memory, Knowledge base and Review sections. The Knowledge base section is a markdown editor with live preview, `[[slug]]` links that open the page in place, backlinks, and a "not written yet" list for the reserved `glossary`, `decisions` and `schema` pages; saves check the version the editor loaded and report a conflict instead of overwriting. Review lists change batches with diffs and Accept, Reject and Revert. Memory moved here from the project's tabs. New admin routes under `/projects/:id/knowledge` and a `knowledge` permission (`read`, `update`) granted to admins only.
