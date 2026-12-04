import type { ReplyDraft } from "@project-os/contracts";
import type { ActionRow } from "./prompts.ts";

/** A Discord embed as raw API JSON. */
export interface DiscordEmbed {
  title: string;
  description: string;
  color: number;
  fields: Array<{ name: string; value: string; inline?: boolean }>;
  footer: { text: string };
}

/** Embed descriptions hold 4096 characters, field values 1024. */
const DESCRIPTION_MAX = 3900;
const FIELD_MAX = 1000;
const TITLE_MAX = 250;
const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** A draft email as an embed: the subject as its title, To (and Cc) as fields, the body as its text. */
export const draftEmbed = (draft: ReplyDraft): DiscordEmbed => ({
  title: clip(`✉️ ${draft.subject}`, TITLE_MAX),
  description: clip(draft.body, DESCRIPTION_MAX),
  color: 0x5865f2,
  fields: [
    { name: "To", value: clip(draft.to, FIELD_MAX) || "—", inline: true },
    ...(draft.cc ? [{ name: "Cc", value: clip(draft.cc, FIELD_MAX), inline: true }] : []),
  ],
  footer: { text: "Draft only. Nothing has been sent." },
});

/** The "Open in email" link button, when the draft has a page to open it. */
export const draftComponents = (draft: ReplyDraft): ActionRow[] =>
  draft.openUrl === undefined || !/^https?:\/\//.test(draft.openUrl)
    ? []
    : [
        {
          type: 1,
          components: [{ type: 2, style: 5, label: "Open in email", url: draft.openUrl }],
        },
      ];
