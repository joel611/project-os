---
"@project-os/web": minor
---

The private chat shows "Thinking…" the moment a message is sent, then streams the Coordinator's acknowledgement in as it is written. Your message appears at once under the id it is saved with, so it never shows twice. Starting a chat opens the chat page as soon as the message is routed, and the acknowledgement finishes there. If the answer is cut short, the page drops the draft and reloads the chat once.
