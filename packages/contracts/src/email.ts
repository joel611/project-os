import { Schema } from "effect";
import { Requester } from "./entities.ts";

/** The Google scope that lets the Email Digest read a mailbox, and nothing more. */
export const GMAIL_READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

/** The mailbox choice that reads the whole inbox; any other value is a Gmail label id. */
export const EMAIL_LABEL_ALL = "all";

/** `intent` of a Ticket an email opened. Its text is from an outside sender. */
export const EMAIL_TASK_INTENT = "email_request";

/** A Gmail label a person may limit the digest to. */
export const EmailLabel = Schema.Struct({ id: Schema.String, name: Schema.String });
export type EmailLabel = typeof EmailLabel.Type;

const Timestamp = Schema.String;

/** Where an email stands: waiting for a project, filed under one, or dropped by the person. */
export const EmailStatus = Schema.Literals(["unassigned", "assigned", "dismissed"]);
export type EmailStatus = typeof EmailStatus.Type;

/** Who filed an email: the classifier (at or above the confidence threshold) or the person. */
export const EmailAssignedBy = Schema.Literals(["classifier", "person"]);
export type EmailAssignedBy = typeof EmailAssignedBy.Type;

/**
 * An email from a person's mailbox, as kept for the Email Digest. `body` is redacted and only
 * kept while the email waits for a project; once its facts are in Project Memory it is empty.
 */
export const EmailItem = Schema.Struct({
  id: Schema.NonEmptyString,
  owner: Requester,
  /** Gmail's id for the message, unique per owner. */
  messageId: Schema.String,
  threadId: Schema.String,
  fromName: Schema.NullOr(Schema.String),
  fromAddress: Schema.String,
  subject: Schema.String,
  body: Schema.String,
  receivedAt: Timestamp,
  status: EmailStatus,
  projectId: Schema.NullOr(Schema.String),
  assignedBy: Schema.NullOr(EmailAssignedBy),
  /** The classifier's best guess and how sure it was; null when it could not answer. */
  suggestedProjectId: Schema.NullOr(Schema.String),
  confidence: Schema.NullOr(Schema.Finite),
});
export type EmailItem = typeof EmailItem.Type;

/** Gmail on the web. A link to an email always starts here. */
export const GMAIL_WEB = "https://mail.google.com/";

/** `sourceMetadata` of a memory entry saved from an email. The body is redacted and cut. */
export const EmailDigestSource = Schema.Struct({
  source: Schema.Literal("email_digest"),
  from: Schema.String,
  subject: Schema.String,
  receivedAt: Timestamp,
  quote: Schema.String,
  assignedBy: EmailAssignedBy,
  /**
   * The email's thread in Gmail; entries saved before links have none. Only Gmail links pass,
   * since workers can write any `sourceMetadata` and the dashboard renders this as a link.
   */
  url: Schema.optionalKey(Schema.String.check(Schema.isStartingWith(GMAIL_WEB))),
});
export type EmailDigestSource = typeof EmailDigestSource.Type;
export const isEmailDigestSource = Schema.is(EmailDigestSource);

/** `GET /me/email`: whether the person's mailbox is read, and what they may file mail under. */
export const MyEmail = Schema.Struct({
  /** Email indexing is set up on this Coordinator (Google client with the Gmail scope). */
  available: Schema.Boolean,
  enabled: Schema.Boolean,
  /** What is read: `all` (the inbox) or one Gmail label id; null until the person has chosen. */
  label: Schema.NullOr(Schema.String),
  /** The Gmail link is missing or lacks the read scope: `/connect google` again. */
  needsReconnect: Schema.Boolean,
  lastSyncAt: Schema.NullOr(Timestamp),
  /** The person opted in: an email asking for work opens a Ticket. */
  createTasks: Schema.Boolean,
  /** Projects an email can be filed under: a member may not list projects, so they come here. */
  projects: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
});
export type MyEmail = typeof MyEmail.Type;

/** One line of the person's own Gmail, read live. `projectId` is set once it is filed. */
export const EmailSummary = Schema.Struct({
  messageId: Schema.String,
  threadId: Schema.String,
  fromName: Schema.NullOr(Schema.String),
  fromAddress: Schema.String,
  subject: Schema.String,
  snippet: Schema.String,
  receivedAt: Timestamp,
  projectId: Schema.NullOr(Schema.String),
});
export type EmailSummary = typeof EmailSummary.Type;

/** `GET /me/email/messages`: a page of the person's Gmail, newest first. */
export const EmailPage = Schema.Struct({
  messages: Schema.Array(EmailSummary),
  /** Pass it as `page` for the next page; null at the end. */
  next: Schema.NullOr(Schema.String),
});
export type EmailPage = typeof EmailPage.Type;

/** `GET /me/email/messages/:messageId`: one email, opened live from Gmail. */
export const EmailMessage = Schema.Struct({
  messageId: Schema.String,
  threadId: Schema.String,
  fromName: Schema.NullOr(Schema.String),
  fromAddress: Schema.String,
  subject: Schema.String,
  body: Schema.String,
  receivedAt: Timestamp,
  projectId: Schema.NullOr(Schema.String),
});
export type EmailMessage = typeof EmailMessage.Type;

export const SetMyEmailEnabled = Schema.Struct({
  enabled: Schema.Boolean,
  /** Required to switch on: `all`, or a Gmail label id. Sent again, it changes the label. */
  label: Schema.optionalKey(Schema.NonEmptyString),
  /** Opt in to Tickets from email. Left out, the choice stays as it is. */
  createTasks: Schema.optionalKey(Schema.Boolean),
});
export const EmailLabels = Schema.Array(EmailLabel);
export const AssignEmail = Schema.Struct({
  /** The project the email is filed under. */
  projectId: Schema.NonEmptyString,
});
export type AssignEmail = typeof AssignEmail.Type;
