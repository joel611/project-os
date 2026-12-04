import { Context, type Effect } from "effect";
import type {
  KbChange,
  KbChangeStatus,
  KbLogEntry,
  KbPage,
  KbRevision,
} from "../../domain/knowledge-base/index.ts";

/** A project's Knowledge Base: pages, the links between them, change batches and the log. */
export class KnowledgeBaseRepository extends Context.Service<
  KnowledgeBaseRepository,
  {
    /** Pages by slug. */
    readonly listPages: (projectId: string) => Effect.Effect<ReadonlyArray<KbPage>>;
    readonly getPage: (projectId: string, slug: string) => Effect.Effect<KbPage | null>;
    /** Pages whose title, summary or body contains `query` (case-insensitive), newest first. */
    readonly searchPages: (
      projectId: string,
      query: string,
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<KbPage>>;
    /** Inserts the page, or replaces the one with the same `(projectId, slug)`. */
    readonly putPage: (page: KbPage) => Effect.Effect<void>;
    readonly deletePage: (pageId: string) => Effect.Effect<void>;
    /** Replaces what a page links to. */
    readonly setLinks: (
      page: Pick<KbPage, "id" | "projectId">,
      toSlugs: ReadonlyArray<string>,
    ) => Effect.Effect<void>;
    /** Slugs of the pages that link to `slug`. */
    readonly backlinks: (projectId: string, slug: string) => Effect.Effect<ReadonlyArray<string>>;

    readonly insertChange: (
      change: KbChange,
      revisions: ReadonlyArray<KbRevision>,
    ) => Effect.Effect<void>;
    readonly getChange: (changeId: string) => Effect.Effect<KbChange | null>;
    /** Newest first. */
    readonly listChanges: (
      projectId: string,
      options?: { readonly status?: KbChangeStatus; readonly limit?: number },
    ) => Effect.Effect<ReadonlyArray<KbChange>>;
    readonly setChangeStatus: (
      changeId: string,
      status: KbChangeStatus,
      decidedBy: string | null,
      decidedAt: string | null,
    ) => Effect.Effect<void>;
    readonly listRevisions: (changeId: string) => Effect.Effect<ReadonlyArray<KbRevision>>;

    readonly appendLog: (entry: KbLogEntry) => Effect.Effect<void>;
    /** Newest first. */
    readonly listLog: (
      projectId: string,
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<KbLogEntry>>;
  }
>()("@project-os/core/KnowledgeBaseRepository") {}
