import type { ChatMessage, ChatSendChunk, ChatView } from "@project-os/contracts";

/**
 * The Coordinator's acknowledgement while a send is answered: `id` is null until the message is
 * routed ("thinking…"), then the id it will be saved under, with the text written so far.
 */
export interface Draft {
  readonly id: string | null;
  readonly text: string;
}

/** Drawn the moment a message is sent, before the Coordinator has said anything. */
export const THINKING: Draft = { id: null, text: "" };

/**
 * The draft after a chunk of the send's answer: `start` opens it under the acknowledgement's
 * message id, `text-delta` adds to it, `finish` ends it. Other chunks leave it as it is.
 */
export const nextDraft = (draft: Draft | null | undefined, chunk: ChatSendChunk): Draft | null => {
  if (chunk.type === "start") return { id: chunk.messageId, text: "" };
  if (chunk.type === "finish") return null;
  if (chunk.type === "text-delta")
    return draft ? { ...draft, text: draft.text + chunk.delta } : null;
  return draft ?? null;
};

/** The draft to draw: none once the saved acknowledgement is among the messages. */
export const shownDraft = (
  draft: Draft | null | undefined,
  messages: ReadonlyArray<ChatMessage>,
): Draft | null => (draft && !messages.some((m) => m.id === draft.id) ? draft : null);

/** `chat` with `message` at the end, unless it is there already (it came another way). */
export const withMessage = (chat: ChatView, message: ChatMessage): ChatView =>
  chat.messages.some((m) => m.id === message.id)
    ? chat
    : { ...chat, messages: [...chat.messages, message] };
