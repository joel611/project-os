import { Schema } from "effect";
import {
  CreateChannelInstruction,
  CreateThreadInstruction,
  InboundAttachment,
  ReactInstruction,
  RenameChannelInstruction,
  ResolveAttachmentsInstruction,
  PromptInstruction,
  ReplyInstruction,
} from "@project-os/contracts";
import { Elysia } from "elysia";
import { type ActionRow, promptComponents } from "./prompts.ts";
import { draftEmbed, draftComponents, type DiscordEmbed } from "./draft.ts";

export interface ReplyTarget {
  channelId: string;
  threadId?: string;
}
/**
 * Who a message may notify: only the users listed. Never `@everyone`, `@here`, or a role. The
 * Discord client defaults to this with nobody listed, for every message it sends.
 */
export const allowedMentions = (userIds: ReadonlyArray<string> = []) => ({
  parse: [] as never[],
  users: [...userIds],
});
/** A file posted with a reply, already downloaded. */
export interface ReplyUpload {
  filename: string;
  data: Uint8Array;
}
export type PostToDiscord = (
  target: ReplyTarget,
  content: string,
  files?: ReadonlyArray<ReplyUpload>,
  pingUserIds?: ReadonlyArray<string>,
) => Promise<void>;
/** Creates a text channel; resolves to its id and Discord's final name. */
export type CreateDiscordChannel = (name: string) => Promise<{ channelId: string; name: string }>;
/** Renames a channel; resolves to its id and Discord's final name. */
export type RenameDiscordChannel = (input: {
  channelId: string;
  name: string;
}) => Promise<{ channelId: string; name: string }>;
/** Starts a public thread on a message; resolves to the thread's id. */
export type CreateDiscordThread = (input: {
  channelId: string;
  /** Unset: a thread in the channel with no starter message. */
  messageId?: string;
  name: string;
}) => Promise<{ threadId: string }>;
/** Adds a reaction to a message; `threadId` is set when the message is inside a thread. */
export type ReactInDiscord = (input: {
  channelId: string;
  threadId?: string;
  messageId: string;
  emoji: string;
}) => Promise<void>;
/** Re-reads a message and returns its files with fresh download links. */
export type ResolveDiscordAttachments = (input: {
  channelId: string;
  messageId: string;
}) => Promise<ReadonlyArray<InboundAttachment>>;
/** Posts a message with components (a prompt's buttons); resolves to the message's id. */
export type PostDiscordPrompt = (
  target: ReplyTarget,
  message: { content: string; components: ActionRow[]; embeds?: DiscordEmbed[] },
) => Promise<{ messageId: string }>;

const decode = Schema.decodeUnknownOption(ReplyInstruction);
const decodeCreate = Schema.decodeUnknownOption(CreateChannelInstruction);
const decodeRename = Schema.decodeUnknownOption(RenameChannelInstruction);
const decodeThread = Schema.decodeUnknownOption(CreateThreadInstruction);
const decodeReact = Schema.decodeUnknownOption(ReactInstruction);
const decodeResolve = Schema.decodeUnknownOption(ResolveAttachmentsInstruction);

const decodePrompt = Schema.decodeUnknownOption(PromptInstruction);

/**
 * Coordinator-facing endpoints: `/reply` posts a message, `/channels` creates a channel,
 * `/threads` opens a thread on a message, `/reactions` reacts to one, `/prompts` posts a
 * question with buttons, `/attachments` re-reads a message for fresh file links. All execute
 * Coordinator instructions; no decisions are made here.
 * Without `createChannel` / `renameChannel` / `createThread` / `react` / `postPrompt` / `resolveAttachments`,
 * that endpoint answers 501.
 */
export const createReplyApp = (
  post: PostToDiscord,
  createChannel?: CreateDiscordChannel,
  createThread?: CreateDiscordThread,
  react?: ReactInDiscord,
  postPrompt?: PostDiscordPrompt,
  resolveAttachments?: ResolveDiscordAttachments,
  renameChannel?: RenameDiscordChannel,
) =>
  new Elysia()
    .post("/attachments", async ({ body, set }) => {
      const parsed = decodeResolve(body);
      if (parsed._tag === "None" || parsed.value.channelType !== "discord") {
        set.status = 400;
        return { error: "invalid attachments instruction" };
      }
      if (!resolveAttachments) {
        set.status = 501;
        return { error: "this adapter can't read attachments" };
      }
      try {
        const { channelId, messageId } = parsed.value;
        return { attachments: await resolveAttachments({ channelId, messageId }) };
      } catch (err) {
        set.status = 502;
        return { error: err instanceof Error ? err.message : "discord attachments read failed" };
      }
    })
    .post("/channels/rename", async ({ body, set }) => {
      const parsed = decodeRename(body);
      if (parsed._tag === "None" || parsed.value.channelType !== "discord") {
        set.status = 400;
        return { error: "invalid rename channel instruction" };
      }
      if (!renameChannel) {
        set.status = 501;
        return { error: "this adapter can't rename channels" };
      }
      try {
        const { channelId, name } = parsed.value;
        return await renameChannel({ channelId, name });
      } catch (err) {
        set.status = 502;
        return { error: err instanceof Error ? err.message : "discord channel rename failed" };
      }
    })
    .post("/reactions", async ({ body, set }) => {
      const parsed = decodeReact(body);
      if (parsed._tag === "None" || parsed.value.channelType !== "discord") {
        set.status = 400;
        return { error: "invalid reaction instruction" };
      }
      if (!react) {
        set.status = 501;
        return { error: "this adapter can't react to messages" };
      }
      const { channelId, threadId, messageId, emoji } = parsed.value;
      try {
        await react({
          channelId,
          ...(threadId === undefined ? {} : { threadId }),
          messageId,
          emoji,
        });
        return { ok: true };
      } catch (err) {
        set.status = 502;
        return { error: err instanceof Error ? err.message : "discord reaction failed" };
      }
    })
    .post("/prompts", async ({ body, set }) => {
      const parsed = decodePrompt(body);
      if (parsed._tag === "None" || parsed.value.channelType !== "discord") {
        set.status = 400;
        return { error: "invalid prompt instruction" };
      }
      if (!postPrompt) {
        set.status = 501;
        return { error: "this adapter can't post prompts" };
      }
      const { channelId, threadId, content } = parsed.value;
      try {
        return await postPrompt(threadId === undefined ? { channelId } : { channelId, threadId }, {
          content,
          components: promptComponents(parsed.value),
        });
      } catch (err) {
        set.status = 502;
        return { error: err instanceof Error ? err.message : "discord prompt post failed" };
      }
    })
    .post("/threads", async ({ body, set }) => {
      const parsed = decodeThread(body);
      if (parsed._tag === "None" || parsed.value.channelType !== "discord") {
        set.status = 400;
        return { error: "invalid create thread instruction" };
      }
      if (!createThread) {
        set.status = 501;
        return { error: "this adapter can't open threads" };
      }
      const { channelId, messageId, name } = parsed.value;
      try {
        return await createThread({
          channelId,
          ...(messageId === undefined ? {} : { messageId }),
          name,
        });
      } catch (err) {
        set.status = 502;
        return { error: err instanceof Error ? err.message : "discord thread create failed" };
      }
    })
    .post("/channels", async ({ body, set }) => {
      const parsed = decodeCreate(body);
      if (parsed._tag === "None" || parsed.value.channelType !== "discord") {
        set.status = 400;
        return { error: "invalid create channel instruction" };
      }
      if (!createChannel) {
        set.status = 501;
        return { error: "this adapter can't create channels" };
      }
      try {
        return await createChannel(parsed.value.name);
      } catch (err) {
        set.status = 502;
        return { error: err instanceof Error ? err.message : "discord channel create failed" };
      }
    })
    .post("/reply", async ({ body, set }) => {
      const parsed = decode(body);
      if (parsed._tag === "None" || parsed.value.channelType !== "discord") {
        set.status = 400;
        return { error: "invalid reply instruction" };
      }
      const { channelId, threadId, content, files, pingUserIds, draft } = parsed.value;
      try {
        const target = threadId === undefined ? { channelId } : { channelId, threadId };
        if (draft !== undefined) {
          // A draft email: an embed, with the "Open in email" link button when there is a page.
          if (!postPrompt) {
            set.status = 501;
            return { error: "this adapter can't post drafts" };
          }
          await postPrompt(target, {
            content,
            embeds: [draftEmbed(draft)],
            components: draftComponents(draft),
          });
          return { ok: true };
        }
        if (files === undefined || files.length === 0) {
          await post(target, content, undefined, pingUserIds);
        } else {
          const uploads = await Promise.all(
            files.map(async ({ filename, url }) => {
              // The Coordinator's own signed link: no redirects, so it can't be pointed elsewhere.
              const res = await fetch(url, { redirect: "manual" });
              if (!res.ok) throw new Error(`could not download ${filename} (${res.status})`);
              return { filename, data: new Uint8Array(await res.arrayBuffer()) };
            }),
          );
          await post(target, content, uploads, pingUserIds);
        }
        return { ok: true };
      } catch (err) {
        set.status = 502;
        return { error: err instanceof Error ? err.message : "discord post failed" };
      }
    });
