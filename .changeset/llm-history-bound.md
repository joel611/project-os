---
"@project-os/agent-runtime": patch
---

Bound the Coordinator's model input. Each project reply (status answer, completed or blocked ticket notice) now starts a new context and sends only its instructions and its own prompt, instead of the project's whole reply history. Admin and Sidekick sessions keep their history but compact it before it passes 64k tokens, instead of near the model's 1M-token window.
