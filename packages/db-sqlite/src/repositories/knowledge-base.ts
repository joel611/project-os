import type { KnowledgeBaseRepository } from "@project-os/core";
import { and, desc, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { kbChanges, kbLinks, kbLog, kbPageRevisions, kbPages } from "../schema/index.ts";
import { q, type SqliteDb } from "./db.ts";

type Impl = (typeof KnowledgeBaseRepository)["Service"];

export const makeKnowledgeBaseRepository = (db: SqliteDb): Impl => ({
  listPages: (projectId) =>
    q(() =>
      db.select().from(kbPages).where(eq(kbPages.projectId, projectId)).orderBy(kbPages.slug),
    ),
  getPage: (projectId, slug) =>
    q(() =>
      db
        .select()
        .from(kbPages)
        .where(and(eq(kbPages.projectId, projectId), eq(kbPages.slug, slug)))
        .limit(1),
    ).pipe(Effect.map((rows) => rows[0] ?? null)),
  searchPages: (projectId, query, limit) =>
    q(() =>
      db
        .select()
        .from(kbPages)
        .where(
          and(
            eq(kbPages.projectId, projectId),
            // instr avoids LIKE wildcard escaping; lower() makes it case-insensitive.
            sql`instr(lower(${kbPages.title} || char(10) || ${kbPages.summary} || char(10) || ${kbPages.body}), lower(${query})) > 0`,
          ),
        )
        .orderBy(desc(kbPages.updatedAt))
        .limit(limit ?? -1),
    ),
  putPage: (page) =>
    q(() =>
      db
        .insert(kbPages)
        .values(page)
        .onConflictDoUpdate({
          target: [kbPages.projectId, kbPages.slug],
          set: {
            title: page.title,
            summary: page.summary,
            body: page.body,
            version: page.version,
            updatedBy: page.updatedBy,
            updatedAt: page.updatedAt,
          },
        }),
    ).pipe(Effect.asVoid),
  deletePage: (pageId) =>
    q(async () => {
      await db.delete(kbLinks).where(eq(kbLinks.fromPageId, pageId));
      await db.delete(kbPages).where(eq(kbPages.id, pageId));
    }),
  setLinks: (page, toSlugs) =>
    q(async () => {
      await db.delete(kbLinks).where(eq(kbLinks.fromPageId, page.id));
      if (toSlugs.length > 0) {
        await db
          .insert(kbLinks)
          .values(
            toSlugs.map((toSlug) => ({ fromPageId: page.id, projectId: page.projectId, toSlug })),
          );
      }
    }),
  backlinks: (projectId, slug) =>
    q(() =>
      db
        .select({ slug: kbPages.slug })
        .from(kbLinks)
        .innerJoin(kbPages, eq(kbPages.id, kbLinks.fromPageId))
        .where(and(eq(kbLinks.projectId, projectId), eq(kbLinks.toSlug, slug)))
        .orderBy(kbPages.slug),
    ).pipe(Effect.map((rows) => rows.map((r) => r.slug))),

  insertChange: (change, revisions) =>
    q(async () => {
      await db.insert(kbChanges).values(change);
      if (revisions.length > 0) await db.insert(kbPageRevisions).values([...revisions]);
    }),
  getChange: (changeId) =>
    q(() => db.select().from(kbChanges).where(eq(kbChanges.id, changeId)).limit(1)).pipe(
      Effect.map((rows) => rows[0] ?? null),
    ),
  listChanges: (projectId, options) =>
    q(() =>
      db
        .select()
        .from(kbChanges)
        .where(
          and(
            eq(kbChanges.projectId, projectId),
            options?.status === undefined ? undefined : eq(kbChanges.status, options.status),
          ),
        )
        .orderBy(desc(kbChanges.createdAt), desc(sql`rowid`))
        .limit(options?.limit ?? -1),
    ),
  setChangeStatus: (changeId, status, decidedBy, decidedAt) =>
    q(() =>
      db.update(kbChanges).set({ status, decidedBy, decidedAt }).where(eq(kbChanges.id, changeId)),
    ).pipe(Effect.asVoid),
  listRevisions: (changeId) =>
    q(() =>
      db
        .select()
        .from(kbPageRevisions)
        .where(eq(kbPageRevisions.changeId, changeId))
        .orderBy(sql`rowid`),
    ),

  appendLog: (entry) => q(() => db.insert(kbLog).values(entry)).pipe(Effect.asVoid),
  listLog: (projectId, limit) =>
    q(() =>
      db
        .select()
        .from(kbLog)
        .where(eq(kbLog.projectId, projectId))
        .orderBy(desc(kbLog.at), desc(sql`rowid`))
        .limit(limit ?? -1),
    ),
});
