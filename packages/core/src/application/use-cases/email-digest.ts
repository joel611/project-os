import {
  type EmailAssignedBy,
  type EmailDigestSource,
  type EmailItem,
  type EmailMessage,
  type EmailPage,
  EMAIL_LABEL_ALL,
  GMAIL_WEB,
  type MyEmail,
  type Requester,
} from "@project-os/contracts";
import { Data, Effect } from "effect";
import {
  ChannelDigester,
  Clock,
  EmailClassifier,
  EmailRepository,
  EmailSource,
  IdGenerator,
  KeyValueStore,
  MemoryRepository,
  type MailMessage,
  type Mailbox,
  ProjectRepository,
} from "../ports/index.ts";
import { audit, COORDINATOR } from "./audit.ts";
import { redactEmailBody } from "./email-redact.ts";
import { createEmailTask } from "./email-task.ts";
import { writeMemory } from "./memory.ts";
import type { PlacementRouting } from "./placement.ts";

/** `createdBy` on memory entries the Email Digest saves. */
export const EMAIL_DIGEST_AUTHOR = "email-digest";

/** Auto-file only when the classifier is at least this sure. */
export const EMAIL_AUTO_ASSIGN_THRESHOLD = 0.9;

export interface EmailDigestConfig {
  /** Most mail one mailbox adds per run; the rest is read on the next one. */
  readonly maxPerSync: number;
  readonly threshold: number;
  /** Waiting and dismissed emails older than this are dropped. */
  readonly waitingRetentionMs: number;
  /** Filed emails (kept for what they teach the classifier) older than this are dropped. */
  readonly filedRetentionMs: number;
  /** How a Ticket opened by an email finds a worker. */
  readonly routing?: PlacementRouting;
}

export const DEFAULT_EMAIL_DIGEST: EmailDigestConfig = {
  maxPerSync: 25,
  threshold: EMAIL_AUTO_ASSIGN_THRESHOLD,
  waitingRetentionMs: 30 * 24 * 60 * 60_000,
  filedRetentionMs: 365 * 24 * 60 * 60_000,
};

/** How many hand-filed emails the classifier may learn from, and how many it sees per project. */
const EXAMPLES_TOTAL = 60;
const EXAMPLES_PER_PROJECT = 5;
const KNOWN_TITLES = 50;
const TITLE_MAX = 80;
const QUOTE_MAX = 500;
/** Most mail one page of the live view holds. */
export const EMAIL_PAGE_SIZE = 25;

export class EmailNotFound extends Data.TaggedError("EmailNotFound")<{
  readonly emailId: string;
}> {}

/** The email is already filed under a project. */
export class EmailAlreadyFiled extends Data.TaggedError("EmailAlreadyFiled")<{
  readonly messageId: string;
}> {}

export class EmailDigestFailed extends Data.TaggedError("EmailDigestFailed")<{
  readonly message: string;
}> {}

const keyOf = (owner: Requester) => `${owner.channelType}:${owner.id}`;
const fromLine = (e: Pick<EmailItem, "fromName" | "fromAddress">) =>
  e.fromName ? `${e.fromName} <${e.fromAddress}>` : e.fromAddress;
const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const emptyMailbox = (owner: Requester): Mailbox => ({
  owner,
  enabled: false,
  label: null,
  createTasks: false,
  cursor: null,
  lastSyncAt: null,
  needsReconnect: false,
});

/** Switching a mailbox on needs a choice of what to read: `all` or one Gmail label. */
export class EmailLabelRequired extends Data.TaggedError("EmailLabelRequired")<{
  readonly message: string;
}> {}

/**
 * Switches a person's mailbox on or off. Turning it on needs a `label` (`all`, or one Gmail label
 * id), and starts reading from now. Sent again while on, a label changes what is read.
 */
export const setMailboxEnabled = (
  owner: Requester,
  enabled: boolean,
  label?: string,
  createTasks?: boolean,
) =>
  Effect.gen(function* () {
    const repo = yield* EmailRepository;
    const mailbox = (yield* repo.mailbox(owner)) ?? emptyMailbox(owner);
    const chosen = label ?? mailbox.label;
    if (enabled && chosen === null) {
      return yield* new EmailLabelRequired({
        message: "Choose which Gmail label to read: all mail, or one label",
      });
    }
    yield* repo.saveMailbox({
      ...mailbox,
      enabled,
      label: chosen,
      // Switching the mailbox off also withdraws the opt-in.
      createTasks: enabled && (createTasks ?? mailbox.createTasks),
      // A fresh start: mail from before it was switched on is not read.
      ...(enabled ? { needsReconnect: false } : {}),
      ...(enabled && (!mailbox.enabled || mailbox.label === null) ? { cursor: null } : {}),
    });
  });

/** The Gmail labels a person may pick from. */
export const listEmailLabels = (owner: Requester) =>
  Effect.flatMap(EmailSource, (source) => source.labels(owner));

/** `GET /me/email`: the person's mailbox state and the projects mail may be filed under. */
export const getMyEmail = (owner: Requester, available: boolean) =>
  Effect.gen(function* () {
    const repo = yield* EmailRepository;
    const mailbox = yield* repo.mailbox(owner);
    const projects = yield* (yield* ProjectRepository).list;
    const result: MyEmail = {
      available,
      enabled: mailbox?.enabled ?? false,
      label: mailbox?.label ?? null,
      createTasks: mailbox?.createTasks ?? false,
      needsReconnect: mailbox?.needsReconnect ?? false,
      lastSyncAt: mailbox?.lastSyncAt ?? null,
      projects: projects
        .filter((p) => p.status === "active")
        .map((p) => ({ id: p.id, name: p.name })),
    };
    return result;
  });

/** What the live view reads: the label the person chose to digest, else the whole inbox. */
const viewedLabel = (mailbox: Mailbox | null) => mailbox?.label ?? EMAIL_LABEL_ALL;

/**
 * `GET /me/email/messages`: a page of the person's own Gmail, read now. Nothing is stored; mail
 * already filed under a project says which.
 */
export const listMyEmail = (owner: Requester, page: string | null) =>
  Effect.gen(function* () {
    const repo = yield* EmailRepository;
    const read = yield* (yield* EmailSource).list({
      owner,
      label: viewedLabel(yield* repo.mailbox(owner)),
      limit: EMAIL_PAGE_SIZE,
      page,
    });
    const filed = yield* repo.filed(
      owner,
      read.messages.map((m) => m.messageId),
    );
    const result: EmailPage = {
      messages: read.messages.map((m) => ({
        ...m,
        projectId: filed.find((f) => f.messageId === m.messageId)?.projectId ?? null,
      })),
      next: read.next,
    };
    return result;
  });

/** `GET /me/email/messages/:messageId`: one email of the person's own, opened live. */
export const openMyEmail = (owner: Requester, messageId: string) =>
  Effect.gen(function* () {
    const message = yield* (yield* EmailSource).get(owner, messageId);
    if (!message) return yield* new EmailNotFound({ emailId: messageId });
    const [filed] = yield* (yield* EmailRepository).filed(owner, [messageId]);
    const result: EmailMessage = { ...message, projectId: filed?.projectId ?? null };
    return result;
  });

/** Writes what an email says to the project's memory, then stores the email without its body. */
const fileEmail = (
  email: EmailItem,
  projectId: string,
  by: EmailAssignedBy,
  routing: PlacementRouting,
  confidence: number | null,
) =>
  Effect.gen(function* () {
    const repo = yield* EmailRepository;
    const project = yield* (yield* ProjectRepository).get(projectId);
    const known = (yield* (yield* MemoryRepository).list(projectId, { limit: KNOWN_TITLES })).map(
      (m) => m.title,
    );
    const points = yield* (yield* ChannelDigester)
      .digest({
        projectName: project.name,
        projectContext: project.customInstructions,
        known,
        messages: [
          {
            id: email.messageId,
            sender: fromLine(email),
            content: `Email subject: ${email.subject}\n\n${email.body}`,
            sentAt: email.receivedAt,
          },
        ],
      })
      .pipe(Effect.mapError((e) => new EmailDigestFailed({ message: e.message })));

    const source: EmailDigestSource = {
      source: "email_digest",
      from: fromLine(email),
      subject: email.subject,
      receivedAt: email.receivedAt,
      quote: clip(email.body, QUOTE_MAX),
      assignedBy: by,
      // No account index or address: Project Memory is shared, and this must not name the owner.
      url: `${GMAIL_WEB}mail/#all/${email.threadId}`,
    };
    for (const point of points) {
      yield* writeMemory({
        projectId,
        type: point.type,
        title: point.title.slice(0, TITLE_MAX),
        content: point.content,
        workerId: EMAIL_DIGEST_AUTHOR,
        sourceMetadata: source,
      });
    }
    // Mail is stored only now it is filed, and without its body: what was worth keeping is in memory.
    yield* repo.insert({
      ...email,
      status: "assigned",
      projectId,
      assignedBy: by,
      suggestedProjectId: confidence === null ? null : projectId,
      confidence,
      body: "",
    });
    yield* audit({
      kind: "digest_event",
      action: by === "classifier" ? "email_filed" : "email_assigned",
      actor: COORDINATOR,
      projectId,
      summary: `Filed 1 email${by === "person" ? " (assigned by hand)" : ""}, saved ${points.length} to Project Memory`,
      payload: { messages: 1, saved: points.map((p) => p.title.slice(0, TITLE_MAX)), email: true },
    });
    // Read now, not at sync start: the person may have opted out meanwhile.
    const mailbox = yield* repo.mailbox(email.owner);
    if (mailbox?.enabled && mailbox.createTasks) {
      // The email is filed either way: a task that can't be opened must not undo that.
      yield* createEmailTask({ email, projectId, routing }).pipe(
        Effect.catchCause((cause) => Effect.logError("email task failed", cause)),
      );
    }
    return points.length;
  });

/** A mail message as the digest holds it before filing: redacted, with no project yet. */
const toEmailItem = (owner: Requester, id: string, message: MailMessage): EmailItem => ({
  id,
  owner,
  messageId: message.messageId,
  threadId: message.threadId,
  fromName: message.fromName,
  fromAddress: message.fromAddress,
  subject: clip(message.subject, 300),
  body: redactEmailBody(message.body),
  receivedAt: message.receivedAt,
  status: "unassigned",
  projectId: null,
  assignedBy: null,
  suggestedProjectId: null,
  confidence: null,
});

/**
 * A person files one of their emails under a project. It is read from Gmail now, redacted,
 * digested into the project's memory and stored without its body. Mail already filed is
 * `EmailAlreadyFiled`; mail Gmail no longer has is `EmailNotFound`.
 */
export const assignEmail = (
  owner: Requester,
  messageId: string,
  projectId: string,
  routing: PlacementRouting = {},
) =>
  Effect.gen(function* () {
    const [filed] = yield* (yield* EmailRepository).filed(owner, [messageId]);
    if (filed) return yield* new EmailAlreadyFiled({ messageId });
    const message = yield* (yield* EmailSource).get(owner, messageId);
    if (!message) return yield* new EmailNotFound({ emailId: messageId });
    const id = yield* Effect.flatMap(IdGenerator, (g) => g.next);
    return {
      saved: yield* fileEmail(toEmailItem(owner, id, message), projectId, "person", routing, null),
    };
  });

const projectChoices = Effect.gen(function* () {
  const projects = yield* (yield* ProjectRepository).list;
  const examples = yield* (yield* EmailRepository).examples(EXAMPLES_TOTAL);
  return projects.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.customInstructions,
    examples: examples
      .filter((e) => e.projectId === p.id)
      .slice(0, EXAMPLES_PER_PROJECT)
      .map((e) => ({ from: e.fromAddress, subject: e.subject })),
  }));
});

/** Reads one mailbox: stores new mail redacted, classifies it, files the sure ones. */
const syncMailbox = (mailbox: Mailbox, config: EmailDigestConfig) =>
  Effect.gen(function* () {
    const repo = yield* EmailRepository;
    const now = (yield* Effect.flatMap(Clock, (c) => c.now)).toISOString();
    const read = yield* (yield* EmailSource)
      .sync({
        owner: mailbox.owner,
        label: mailbox.label!,
        cursor: mailbox.cursor,
        limit: config.maxPerSync,
      })
      .pipe(
        Effect.catchTag("EmailSourceError", (e) =>
          Effect.gen(function* () {
            yield* Effect.logWarning(`email sync failed for ${keyOf(mailbox.owner)}`, e.message);
            if (e.reconnect) yield* repo.saveMailbox({ ...mailbox, needsReconnect: true });
            return undefined;
          }),
        ),
      );
    if (!read) return 0;

    let stored = 0;
    for (const message of read.messages) {
      // Filed already, by hand or by an earlier run.
      if ((yield* repo.filed(mailbox.owner, [message.messageId])).length > 0) continue;
      stored++;
      const id = yield* Effect.flatMap(IdGenerator, (g) => g.next);
      yield* classifyAndFile(toEmailItem(mailbox.owner, id, message), config);
    }
    yield* repo.saveMailbox({
      ...mailbox,
      cursor: read.cursor,
      lastSyncAt: now,
      needsReconnect: false,
    });
    return stored;
  });

const classifyAndFile = (email: EmailItem, config: EmailDigestConfig) =>
  Effect.gen(function* () {
    const projects = yield* projectChoices;
    if (projects.length === 0) return;
    const answer = yield* (yield* EmailClassifier)
      .classify({
        from: fromLine(email),
        subject: email.subject,
        body: email.body,
        projects,
      })
      .pipe(
        Effect.catchTag("EmailClassifierError", (e) =>
          Effect.as(Effect.logWarning(`email classify failed: ${e.message}`), undefined),
        ),
      );
    // Mail the classifier is not sure about is not stored: it stays in Gmail for the person.
    if (answer && answer.projectId !== null && answer.confidence >= config.threshold) {
      yield* fileEmail(
        email,
        answer.projectId,
        "classifier",
        config.routing ?? {},
        answer.confidence,
      ).pipe(
        // A failed digest leaves it in Gmail, unfiled, for the person to assign.
        Effect.catchTags({
          EmailDigestFailed: (e) => Effect.logWarning(`email digest failed: ${e.message}`),
          ProjectNotFound: () => Effect.logWarning("email classified to a project that is gone"),
        }),
      );
    }
  });

export interface EmailSyncRun {
  readonly mailboxes: number;
  readonly emails: number;
}

/**
 * The Email Digest run: for every switched-on mailbox, reads what arrived since the last run,
 * and drops old emails. Safe to run every minute; a mailbox is read by one run at a time.
 */
export const syncMailboxes = (config: EmailDigestConfig) =>
  Effect.gen(function* () {
    const repo = yield* EmailRepository;
    const kv = yield* KeyValueStore;
    const nowMs = (yield* Effect.flatMap(Clock, (c) => c.now)).getTime();
    yield* repo.removeOlder({
      waitingBefore: new Date(nowMs - config.waitingRetentionMs).toISOString(),
      filedBefore: new Date(nowMs - config.filedRetentionMs).toISOString(),
    });

    let mailboxes = 0;
    let emails = 0;
    for (const mailbox of yield* repo.enabledMailboxes) {
      // Skipped: one the person has to relink (until they switch it on again), and one with
      // no label chosen yet (nothing is read before they say what).
      if (mailbox.needsReconnect || mailbox.label === null) continue;
      const lock = `email:lock:${keyOf(mailbox.owner)}`;
      if (!(yield* kv.setIfAbsent(lock, "1", { ttlSeconds: 300 }))) continue;
      mailboxes++;
      emails += yield* syncMailbox(mailbox, config).pipe(Effect.ensuring(kv.delete(lock)));
    }
    const run: EmailSyncRun = { mailboxes, emails };
    return run;
  });
