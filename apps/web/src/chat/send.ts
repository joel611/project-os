import type { ChatMessage, ChatSendFrame, ChatView } from "@project-os/contracts";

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

/** The draft once the send is routed: kept, under its id, when an acknowledgement follows. */
export const draftAfter = (frame: ChatSendFrame): Draft | null =>
  frame.ackId === null ? null : { id: frame.ackId, text: "" };

/** The draft with the next piece of the acknowledgement. */
export const grow = (draft: Draft | null | undefined, text: string): Draft | null =>
  draft ? { ...draft, text: draft.text + text } : null;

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
