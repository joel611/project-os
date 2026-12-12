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

/** `POST /me/chats/:ticketId/messages`: a follow-up in a chat. */
export const SendChatMessage = Schema.Struct({ content: Schema.NonEmptyString });
export type SendChatMessage = typeof SendChatMessage.Type;

/** A chat and what has been said in it. */
export const ChatView = Schema.Struct({
  ticket: Ticket,
  messages: Schema.Array(ChatMessage),
});
export type ChatView = typeof ChatView.Type;
