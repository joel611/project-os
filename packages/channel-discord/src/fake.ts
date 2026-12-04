import type { InboundMessage, PromptAnswer, SlashCommand } from "@project-os/contracts";
import { normalizeCommand } from "./commands.ts";
import { type DiscordMessageLike, normalizeMessage } from "./normalize.ts";
import { type ActionRow, normalizePromptClick } from "./prompts.ts";

/** User id of the fake bot; `fakeInbound` mentions it like a person typing @bot. */
export const FAKE_BOT_ID = "fake-bot";

export interface FakeSpeaker {
  channelId: string;
  /** Set to speak inside a thread of `channelId`. */
  threadId?: string;
  userId: string;
  name: string;
  /** Server the channel is in; set to get message links. */
  guildId?: string;
}

/**
 * Builds the message a human would produce in Discord and runs it through the real
 * `normalizeMessage`, so thread, sender and mention handling match production.
 * The message @mentions the bot unless `mention` is false.
 */
export const fakeInbound = (
  speaker: FakeSpeaker,
  content: string,
  options: {
    id?: string;
    at?: Date;
    mention?: boolean;
    attachments?: ReadonlyArray<{
      id: string;
      name: string;
      contentType?: string;
      size: number;
      url: string;
    }>;
  } = {},
): InboundMessage | null => {
  const at = options.at ?? new Date();
  const mention = options.mention ?? true;
  const message: DiscordMessageLike = {
    id: options.id ?? `fake-${at.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
    content: mention && content.trim() !== "" ? `<@${FAKE_BOT_ID}> ${content}` : content,
    createdAt: at,
    author: { id: speaker.userId, username: speaker.name, bot: false },
    member: { displayName: speaker.name },
    channelId: speaker.threadId ?? speaker.channelId,
    ...(speaker.guildId && { guildId: speaker.guildId }),
    channel: speaker.threadId
      ? { isThread: () => true, parentId: speaker.channelId }
      : { isThread: () => false },
    mentions: { users: { has: (id) => mention && id === FAKE_BOT_ID } },
    ...(options.attachments && { attachments: { values: () => options.attachments!.values() } }),
  };
  return normalizeMessage(message, FAKE_BOT_ID);
};

/** Builds the slash command interaction a human would run and normalizes it like production. */
export const fakeCommand = (
  speaker: FakeSpeaker,
  commandName: string,
  options: Record<string, string>,
  id = `fake-cmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
): SlashCommand | null =>
  normalizeCommand({
    id,
    commandName,
    channelId: speaker.threadId ?? speaker.channelId,
    channel: speaker.threadId
      ? { isThread: () => true, parentId: speaker.channelId }
      : { isThread: () => false },
    user: { id: speaker.userId, username: speaker.name },
    member: { displayName: speaker.name },
    options: { data: Object.entries(options).map(([name, value]) => ({ name, value })) },
  });

/**
 * Clicks option `choice` of a prompt posted with `components`, the way a person would (the
 * button, or the select menu's option), and normalizes it like production.
 */
export const fakePromptClick = (
  speaker: FakeSpeaker,
  components: ReadonlyArray<ActionRow>,
  choice: number,
  id = `fake-click-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
): PromptAnswer | null => {
  const parts = components.flatMap((row) => row.components);
  const button = parts.find(
    (c) => c.type === 2 && c.style !== 5 && c.custom_id.endsWith(`:${choice}`),
  );
  const select = parts.find((c) => c.type === 3);
  const customId =
    (button && "custom_id" in button ? button.custom_id : undefined) ??
    (select && "custom_id" in select ? select.custom_id : undefined);
  if (customId === undefined) return null;
  return normalizePromptClick({
    id,
    customId,
    ...(button ? {} : { values: [String(choice)] }),
    channelId: speaker.threadId ?? speaker.channelId,
    channel: speaker.threadId
      ? { isThread: () => true, parentId: speaker.channelId }
      : { isThread: () => false },
    user: { id: speaker.userId, username: speaker.name },
    member: { displayName: speaker.name },
  });
};
