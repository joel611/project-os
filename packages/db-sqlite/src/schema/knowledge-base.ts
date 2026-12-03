import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { projects } from "./project.ts";

/** A page of a project's Knowledge Base: markdown with `[[slug]]` links. `index` is never stored. */
export const kbPages = sqliteTable(
  "kb_pages",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    body: text("body").notNull(),
    version: integer("version").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("kb_pages_project_slug_uq").on(t.projectId, t.slug)],
);

/** The `[[slug]]` links a page's body makes, kept in step on every write. */
export const kbLinks = sqliteTable(
  "kb_links",
  {
    fromPageId: text("from_page_id")
      .notNull()
      .references(() => kbPages.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    toSlug: text("to_slug").notNull(),
  },
  (t) => [
    uniqueIndex("kb_links_uq").on(t.fromPageId, t.toSlug),
    index("kb_links_target_idx").on(t.projectId, t.toSlug),
  ],
);

/** A batch of page edits that is reviewed, accepted and undone as one. */
export const kbChanges = sqliteTable(
  "kb_changes",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    actor: text("actor").notNull(),
    reason: text("reason").notNull(),
    sourceRef: text("source_ref"),
    status: text("status", {
      enum: ["applied", "proposed", "accepted", "rejected", "reverted"],
    }).notNull(),
    createdAt: text("created_at").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: text("decided_at"),
  },
  (t) => [index("kb_changes_project_idx").on(t.projectId, t.status)],
);

/** What one batch did to one page: the text before and after, and the version it was built on. */
export const kbPageRevisions = sqliteTable(
  "kb_page_revisions",
  {
    id: text("id").primaryKey(),
    changeId: text("change_id")
      .notNull()
      .references(() => kbChanges.id, { onDelete: "cascade" }),
    pageId: text("page_id").notNull(),
    slug: text("slug").notNull(),
    titleBefore: text("title_before"),
    summaryBefore: text("summary_before"),
    bodyBefore: text("body_before"),
    titleAfter: text("title_after").notNull(),
    summaryAfter: text("summary_after").notNull(),
    bodyAfter: text("body_after").notNull(),
    baseVersion: integer("base_version").notNull(),
  },
  (t) => [index("kb_page_revisions_change_idx").on(t.changeId)],
);

/** Append-only timeline of what happened to the Knowledge Base. */
export const kbLog = sqliteTable(
  "kb_log",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    at: text("at").notNull(),
    kind: text("kind", {
      enum: ["ingest", "query", "lint", "edit", "accept", "reject", "revert"],
    }).notNull(),
    pageSlug: text("page_slug"),
    changeId: text("change_id"),
    summary: text("summary").notNull(),
    actor: text("actor").notNull(),
  },
  (t) => [index("kb_log_project_idx").on(t.projectId)],
);
