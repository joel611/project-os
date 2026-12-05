import { Effect, Predicate, Schema } from "effect";
import { DraftNotFound, NoPromptChannel } from "../../domain/index.ts";
import { ChannelGateway, IdGenerator, KeyValueStore, PublicBaseUrl } from "../ports/index.ts";
import { ticketChannel } from "./channels.ts";
import { recordDraftPosted } from "./ticket-lifecycle.ts";
import { nowIso } from "./tickets.ts";

/** A draft is kept this long; later, its link says it has expired. */
export const DRAFT_TTL_SECONDS = 30 * 86_400;

/** A draft email reply. Nothing sends it: a person opens it in their mail client. */
export const EmailDraft = Schema.Struct({
  id: Schema.String,
  ticketId: Schema.String,
  to: Schema.String,
  cc: Schema.optionalKey(Schema.String),
  subject: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
});
export type EmailDraft = typeof EmailDraft.Type;

const draftKey = (id: string) => `draft:${id}`;
const decodeDraft = Schema.decodeUnknownOption(Schema.fromJsonString(EmailDraft));

/** Discord shows at most this much of a draft's body; the full text opens in the mail client. */
const PREVIEW_MAX = 1200;

/** A `mailto:` link with every part encoded; line breaks become CRLF as mail clients expect. */
export const draftMailto = (draft: Pick<EmailDraft, "to" | "cc" | "subject" | "body">) => {
  const enc = (text: string) => encodeURIComponent(text.replace(/\r\n|\r|\n/g, "\r\n"));
  const query = [
    ...(draft.cc ? [`cc=${enc(draft.cc)}`] : []),
    `subject=${enc(draft.subject)}`,
    `body=${enc(draft.body)}`,
  ].join("&");
  return `mailto:${draft.to
    .split(",")
    .map((a) => encodeURIComponent(a.trim()))
    .join(",")}?${query}`;
};

/** Where the "Open in email" button goes; undefined when the Coordinator has no public URL. */
export const draftOpenUrl = (base: string, id: string) => {
  if (base === "") return undefined;
  let end = base.length;
  while (end > 0 && base[end - 1] === "/") end--;
  return `${base.slice(0, end)}/drafts/${id}`;
};

/** The draft for a link; fails when it never existed or has expired. */
export const getDraft = (id: string) =>
  Effect.gen(function* () {
    const raw = yield* Effect.flatMap(KeyValueStore, (kv) => kv.get(draftKey(id)));
    const decoded = raw === undefined ? undefined : decodeDraft(raw);
    return yield* Effect.filterOrFail(
      Effect.succeed(decoded?._tag === "Some" ? decoded.value : undefined),
      Predicate.isNotNullish,
      () => new DraftNotFound({ draftId: id }),
    );
  });

/**
 * A Worker has a reply to an outside email ready. It is kept, and posted in the ticket's
 * thread (else the project's default channel) as a draft with a button that opens it in the
 * team member's own mail client, where their signature is added. Nothing is sent.
 */
export const draftReplyOnTicket = (input: {
  readonly ticketId: string;
  readonly to: string;
  readonly cc?: string;
  readonly subject: string;
  readonly body: string;
}) =>
  Effect.gen(function* () {
    const target = yield* ticketChannel(input.ticketId);
    if (!target) {
      return yield* new NoPromptChannel({
        ticketId: input.ticketId,
        message: "The ticket has no thread and its project has no default response channel.",
      });
    }
    const id = yield* Effect.flatMap(IdGenerator, (g) => g.next);
    const createdAt = yield* nowIso;
    const draft: EmailDraft = {
      id,
      ticketId: input.ticketId,
      to: input.to,
      ...(input.cc === undefined ? {} : { cc: input.cc }),
      subject: input.subject,
      body: input.body,
      createdAt,
    };
    yield* Effect.flatMap(KeyValueStore, (kv) =>
      kv.set(draftKey(id), JSON.stringify(draft), { ttlSeconds: DRAFT_TTL_SECONDS }),
    );
    const openUrl = draftOpenUrl(yield* PublicBaseUrl, id);
    const preview =
      draft.body.length > PREVIEW_MAX ? `${draft.body.slice(0, PREVIEW_MAX)}…` : draft.body;
    yield* (yield* ChannelGateway).send({
      channelType: target.channelType,
      channelId: target.channelId,
      ...(target.threadId === undefined ? {} : { threadId: target.threadId }),
      content: "✉️ A reply to the sender is drafted. Nothing has been sent.",
      draft: {
        to: draft.to,
        ...(draft.cc === undefined ? {} : { cc: draft.cc }),
        subject: draft.subject,
        body: preview,
        ...(openUrl === undefined ? {} : { openUrl }),
      },
    });
    yield* recordDraftPosted({
      ticketId: input.ticketId,
      draftId: id,
      subject: draft.subject,
      createdAt,
    });
    return { draftId: id, openUrl: openUrl ?? null };
  });
