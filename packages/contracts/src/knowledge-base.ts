import { Schema } from "effect";

const Id = Schema.NonEmptyString;
const Timestamp = Schema.String;

/** Slugs are lowercase words joined by hyphens, like `export-pipeline`. */
export const KB_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const KbSlug = Schema.String.check(Schema.isPattern(KB_SLUG_PATTERN));

/** Pages every Knowledge Base can have; `index` is generated and never stored. */
export const KB_RESERVED_SLUGS = ["glossary", "decisions", "schema"] as const;

export const KbPage = Schema.Struct({
  id: Id,
  projectId: Id,
  slug: KbSlug,
  title: Schema.String,
  /** One line for the generated index. */
  summary: Schema.String,
  /** Markdown. `[[slug]]` links to another page. */
  body: Schema.String,
  /** Bumped on every write; a change built on an older version conflicts. */
  version: Schema.Int,
  /** `llm` (the maintainer), `worker:<id>`, or the id of the admin who last saved it. */
  updatedBy: Schema.String,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type KbPage = typeof KbPage.Type;

export const KbIndexEntry = Schema.Struct({
  slug: KbSlug,
  title: Schema.String,
  summary: Schema.String,
  updatedAt: Timestamp,
});
export type KbIndexEntry = typeof KbIndexEntry.Type;

export const KbChangeStatus = Schema.Literals([
  "applied",
  "proposed",
  "accepted",
  "rejected",
  "reverted",
]);
export type KbChangeStatus = typeof KbChangeStatus.Type;

/** A batch: every page one ingest, lint fix or admin save touched, reviewed and undone together. */
export const KbChange = Schema.Struct({
  id: Id,
  projectId: Id,
  /** `llm`, or the id of the person who made it. */
  actor: Schema.String,
  reason: Schema.String,
  /** What caused it: a memory entry id, an email id, a lint run. */
  sourceRef: Schema.NullOr(Schema.String),
  status: KbChangeStatus,
  createdAt: Timestamp,
  decidedBy: Schema.NullOr(Schema.String),
  decidedAt: Schema.NullOr(Timestamp),
});
export type KbChange = typeof KbChange.Type;

export const KbRevision = Schema.Struct({
  id: Id,
  changeId: Id,
  pageId: Id,
  slug: KbSlug,
  titleBefore: Schema.NullOr(Schema.String),
  summaryBefore: Schema.NullOr(Schema.String),
  /** Null when the change created the page. */
  bodyBefore: Schema.NullOr(Schema.String),
  titleAfter: Schema.String,
  summaryAfter: Schema.String,
  bodyAfter: Schema.String,
  /** The page version this edit was built on; 0 for a new page. */
  baseVersion: Schema.Int,
});
export type KbRevision = typeof KbRevision.Type;

export const KbLogKind = Schema.Literals([
  "ingest",
  "query",
  "lint",
  "edit",
  "accept",
  "reject",
  "revert",
]);
export type KbLogKind = typeof KbLogKind.Type;

export const KbLogEntry = Schema.Struct({
  id: Id,
  projectId: Id,
  at: Timestamp,
  kind: KbLogKind,
  pageSlug: Schema.NullOr(Schema.String),
  changeId: Schema.NullOr(Schema.String),
  summary: Schema.String,
  actor: Schema.String,
});
export type KbLogEntry = typeof KbLogEntry.Type;

/** One page an ingest or lint pass wants to create or rewrite. */
export const KbEdit = Schema.Struct({
  slug: KbSlug,
  title: Schema.String,
  summary: Schema.String,
  body: Schema.String,
});
export type KbEdit = typeof KbEdit.Type;

// MCP tools

export const KbIndexInput = Schema.Struct({ projectId: Id });
export const KbIndexOutput = Schema.Struct({ pages: Schema.Array(KbIndexEntry) });

export const KbReadInput = Schema.Struct({ projectId: Id, slug: KbSlug });
export const KbReadOutput = Schema.Struct({
  page: KbPage,
  /** Slugs of pages that link here. */
  backlinks: Schema.Array(KbSlug),
});

export const KbSearchInput = Schema.Struct({
  projectId: Id,
  query: Schema.NonEmptyString,
  limit: Schema.optionalKey(Schema.Int),
});
export const KbSearchOutput = Schema.Struct({ pages: Schema.Array(KbIndexEntry) });

export const KbProposeInput = Schema.Struct({
  projectId: Id,
  /** The ticket the knowledge came from. */
  ticketId: Schema.optionalKey(Schema.String),
  reason: Schema.NonEmptyString,
  edits: Schema.Array(KbEdit).check(Schema.isMinLength(1)),
});
export const KbProposeOutput = Schema.Struct({
  change: KbChange,
  /** True when the batch was low-risk and is already in the wiki; false when it waits for an admin. */
  applied: Schema.Boolean,
});

// Dashboard

/** A change batch with the pages it touched, as the Review section shows it. */
export const KbChangeWithRevisions = Schema.Struct({
  change: KbChange,
  revisions: Schema.Array(KbRevision),
});
export type KbChangeWithRevisions = typeof KbChangeWithRevisions.Type;

/** The editor's save: `expectedVersion` is the version it loaded (0 for a new page). */
export const KbSaveInput = Schema.Struct({
  title: Schema.NonEmptyString,
  summary: Schema.String,
  body: Schema.String,
  expectedVersion: Schema.optionalKey(Schema.Int),
});
export type KbSaveInput = typeof KbSaveInput.Type;
