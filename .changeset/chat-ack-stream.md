---
"@project-os/contracts": minor
"@project-os/core": minor
"@project-os/coordinator": minor
"@project-os/agent-runtime": minor
"@project-os/system-prompts": minor
"@project-os/testing": minor
---

The Coordinator acknowledges a private chat message in a sentence ("On it…") when the message goes to a Worker, written by the default model through the new `ChatAcknowledger` port. `POST /me/chats` and `POST /me/chats/:ticketId/messages` stream that acknowledgement as it is written when the request sends `accept: text/event-stream`, as an AI SDK UI message stream (`x-vercel-ai-ui-message-stream: v1`): a `data-chat` part with the routed chat, then `start`, `text-start`, `text-delta`… and `text-end` under the acknowledgement's message id, a second `data-chat` with it saved, `finish` and `[DONE]`. Without that header they answer JSON as before, with the acknowledgement already saved. A send that already left a Coordinator line (queued, remembered, closed chat) gets none, and a model failure leaves the send standing without one. `SendChatMessage` takes an optional UUID `id`, kept as the member message's id.
