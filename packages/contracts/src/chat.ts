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
 * A frame of a send's `text/event-stream` answer (`POST /me/chats`, `POST .../messages`): a
 * `chat` frame once the message is routed, with `ackId` set when an acknowledgement follows; then
 * `delta` frames with its text; then a last `chat` frame with the acknowledgement saved.
 */
export const ChatSendFrame = Schema.Struct({
  chat: ChatView,
  ackId: Schema.NullOr(Schema.String),
});
export type ChatSendFrame = typeof ChatSendFrame.Type;

export const ChatAckDelta = Schema.Struct({ text: Schema.String });
export type ChatAckDelta = typeof ChatAckDelta.Type;
