import { Schema } from "effect";
import { Ticket } from "./entities.ts";

/** Who said it in a private chat: the member, or the Coordinator answering them. */
export const ChatRole = Schema.Literals(["member", "coordinator"]);
export type ChatRole = typeof ChatRole.Type;

export const ChatMessage = Schema.Struct({
  id: Schema.String,
  ticketId: Schema.String,
  role: ChatRole,
  content: Schema.String,
  createdAt: Schema.String,
});
export type ChatMessage = typeof ChatMessage.Type;

/** `POST /me/chats`: the first message of a new private chat, about work in `projectId`. */
export const StartChat = Schema.Struct({
  projectId: Schema.NonEmptyString,
  content: Schema.NonEmptyString,
});
export type StartChat = typeof StartChat.Type;

/**
 * `POST /me/chats/:ticketId/messages`: a follow-up in a chat. `id`, when the page sends one, is
 * the saved message's id, so the bubble it drew before the answer is the same message.
 */
export const SendChatMessage = Schema.Struct({
  content: Schema.NonEmptyString,
  id: Schema.optionalKey(Schema.String.check(Schema.isUUID())),
});
export type SendChatMessage = typeof SendChatMessage.Type;

/** A chat and what has been said in it. */
export const ChatView = Schema.Struct({
  ticket: Ticket,
  messages: Schema.Array(ChatMessage),
});
export type ChatView = typeof ChatView.Type;

/**
 * A chunk of a send's streamed answer (`POST /me/chats`, `POST .../messages` with
 * `accept: text/event-stream`), in the AI SDK UI message stream protocol: SSE `data:` lines of
 * these, ended by `data: [DONE]`. A `data-chat` part carries the routed chat; when an
 * acknowledgement follows, `start` … `text-delta` … `text-end` write it under its message id, and
 * a second `data-chat` carries the chat with it saved. `finish` closes the answer.
 */
export const ChatSendChunk = Schema.Union([
  Schema.Struct({ type: Schema.Literal("data-chat"), data: ChatView }),
  Schema.Struct({ type: Schema.Literal("start"), messageId: Schema.String }),
  Schema.Struct({ type: Schema.Literal("text-start"), id: Schema.String }),
  Schema.Struct({ type: Schema.Literal("text-delta"), id: Schema.String, delta: Schema.String }),
  Schema.Struct({ type: Schema.Literal("text-end"), id: Schema.String }),
  Schema.Struct({ type: Schema.Literal("finish") }),
]);
export type ChatSendChunk = typeof ChatSendChunk.Type;

/** The headers of a streamed send answer: the AI SDK's for a UI message stream. */
export const UI_MESSAGE_STREAM_HEADERS = {
  "content-type": "text/event-stream",
  "cache-control": "no-cache",
  connection: "keep-alive",
  "x-vercel-ai-ui-message-stream": "v1",
  "x-accel-buffering": "no",
} as const;
