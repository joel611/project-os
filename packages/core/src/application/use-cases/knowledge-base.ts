import { Effect } from "effect";
import {
  invalidSlug,
  isLowRisk,
  type KbChange,
  KbChangeNotFound,
  KbChangeNotPending,
  type KbEdit,
  KbConflict,
  KbEditInvalid,
  type KbLogKind,
  type KbPage,
  KbPageNotFound,
  type KbRevision,
  parseLinks,
  toIndexEntry,
} from "../../domain/knowledge-base/index.ts";
import { IdGenerator, KnowledgeBaseRepository } from "../ports/index.ts";
import { nowIso } from "./tickets.ts";

/** The actor recorded for changes the Coordinator's LLM makes; a Worker's batches carry `worker:<id>`. */
export const KB_LLM_ACTOR = "llm";

const nextId = Effect.flatMap(IdGenerator, (g) => g.next);

// Reads

/** The generated index: every page with its one-line summary, by slug. */
export const kbIndex = (input: { readonly projectId: string }) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const pages = yield* kb.listPages(input.projectId);
    return pages.map(toIndexEntry).toSorted((a, b) => a.slug.localeCompare(b.slug));
  });

export const kbListPages = (input: { readonly projectId: string }) =>
  Effect.flatMap(KnowledgeBaseRepository, (kb) => kb.listPages(input.projectId));

export const kbReadPage = (input: { readonly projectId: string; readonly slug: string }) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const page = yield* kb.getPage(input.projectId, input.slug);
    if (page === null) {
      return yield* new KbPageNotFound({ projectId: input.projectId, slug: input.slug });
    }
    const backlinks = yield* kb.backlinks(input.projectId, input.slug);
    return { page, backlinks };
  });

export const kbSearch = (input: {
  readonly projectId: string;
  readonly query: string;
  readonly limit?: number;
}) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const pages = yield* kb.searchPages(input.projectId, input.query, input.limit);
    return pages.map(toIndexEntry);
  });

export const kbListChanges = (input: {
  readonly projectId: string;
  readonly status?: KbChange["status"];
  readonly limit?: number;
}) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const { projectId, ...options } = input;
    const changes = yield* kb.listChanges(projectId, options);
    return yield* Effect.forEach(changes, (change) =>
      Effect.map(kb.listRevisions(change.id), (revisions) => ({ change, revisions })),
    );
  });

export const kbListLog = (input: { readonly projectId: string; readonly limit?: number }) =>
  Effect.flatMap(KnowledgeBaseRepository, (kb) => kb.listLog(input.projectId, input.limit));

// Writes

const log = (input: {
  readonly projectId: string;
  readonly kind: KbLogKind;
  readonly summary: string;
  readonly actor: string;
  readonly changeId: string | null;
  readonly pageSlug?: string;
}) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const id = yield* nextId;
    const at = yield* nowIso;
    yield* kb.appendLog({
      id,
      projectId: input.projectId,
      at,
      kind: input.kind,
      pageSlug: input.pageSlug ?? null,
      changeId: input.changeId,
      summary: input.summary,
      actor: input.actor,
    });
  });

/** Writes one page (new version) and the links its body makes. */
const writePage = (page: KbPage) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    yield* kb.putPage(page);
    yield* kb.setLinks(page, parseLinks(page.body));
  });

/** Applies a batch's pages, each built on the version it recorded. */
const applyRevisions = (
  projectId: string,
  actor: string,
  revisions: ReadonlyArray<KbRevision>,
  at: string,
) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    for (const revision of revisions) {
      const current = yield* kb.getPage(projectId, revision.slug);
      yield* writePage({
        id: revision.pageId,
        projectId,
        slug: revision.slug,
        title: revision.titleAfter,
        summary: revision.summaryAfter,
        body: revision.bodyAfter,
        version: revision.baseVersion + 1,
        updatedBy: actor,
        createdAt: current?.createdAt ?? at,
        updatedAt: at,
      });
    }
  });

const buildChange = (input: {
  readonly projectId: string;
  readonly actor: string;
  readonly reason: string;
  readonly sourceRef: string | null;
  readonly edits: ReadonlyArray<KbEdit>;
}) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const slugs = input.edits.map((e) => e.slug);
    const bad = slugs.map(invalidSlug).find((reason) => reason !== null);
    if (bad) return yield* new KbEditInvalid({ message: bad });
    if (new Set(slugs).size !== slugs.length) {
      return yield* new KbEditInvalid({ message: "A batch names the same page more than once." });
    }
    const changeId = yield* nextId;
    const createdAt = yield* nowIso;
    const existing = new Map<string, KbPage>();
    const revisions: KbRevision[] = [];
    for (const edit of input.edits) {
      const page = yield* kb.getPage(input.projectId, edit.slug);
      if (page !== null) existing.set(edit.slug, page);
      revisions.push({
        id: yield* nextId,
        changeId,
        pageId: page?.id ?? (yield* nextId),
        slug: edit.slug,
        titleBefore: page?.title ?? null,
        summaryBefore: page?.summary ?? null,
        bodyBefore: page?.body ?? null,
        titleAfter: edit.title,
        summaryAfter: edit.summary,
        bodyAfter: edit.body,
        baseVersion: page?.version ?? 0,
      });
    }
    const change: KbChange = {
      id: changeId,
      projectId: input.projectId,
      actor: input.actor,
      reason: input.reason,
      sourceRef: input.sourceRef,
      status: "proposed",
      createdAt,
      decidedBy: null,
      decidedAt: null,
    };
    return { change, revisions, existing };
  });

/**
 * An LLM's batch of page edits (an ingest, a lint fix, a Worker's note). A batch that only
 * adds pages is applied at once; one that rewrites a page waits as `proposed` for an admin.
 */
export const proposeKbEdits = (input: {
  readonly projectId: string;
  readonly actor?: string;
  readonly reason: string;
  readonly sourceRef?: string;
  readonly kind?: Extract<KbLogKind, "ingest" | "lint">;
  readonly edits: ReadonlyArray<KbEdit>;
}) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const actor = input.actor ?? KB_LLM_ACTOR;
    const built = yield* buildChange({
      projectId: input.projectId,
      actor,
      reason: input.reason,
      sourceRef: input.sourceRef ?? null,
      edits: input.edits,
    });
    const applied = isLowRisk(input.edits, new Set(built.existing.keys()));
    const change: KbChange = { ...built.change, status: applied ? "applied" : "proposed" };
    yield* kb.insertChange(change, built.revisions);
    if (applied) yield* applyRevisions(input.projectId, actor, built.revisions, change.createdAt);
    yield* log({
      projectId: input.projectId,
      kind: input.kind ?? "ingest",
      summary: `${applied ? "Applied" : "Proposed"}: ${input.reason}`,
      actor,
      changeId: change.id,
    });
    return { change, applied };
  });

/** An admin's save in the editor: its own one-page batch, applied at once. */
export const saveKbPage = (input: {
  readonly projectId: string;
  readonly actor: string;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  /** The version the editor loaded; a different current version is a conflict. */
  readonly expectedVersion?: number;
}) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const current = yield* kb.getPage(input.projectId, input.slug);
    if (input.expectedVersion !== undefined && input.expectedVersion !== (current?.version ?? 0)) {
      return yield* new KbConflict({ slugs: [input.slug] });
    }
    const built = yield* buildChange({
      projectId: input.projectId,
      actor: input.actor,
      reason: `Edited ${input.slug}`,
      sourceRef: null,
      edits: [input],
    });
    const change: KbChange = { ...built.change, status: "applied" };
    yield* kb.insertChange(change, built.revisions);
    yield* applyRevisions(input.projectId, input.actor, built.revisions, change.createdAt);
    yield* log({
      projectId: input.projectId,
      kind: "edit",
      summary: change.reason,
      actor: input.actor,
      changeId: change.id,
      pageSlug: input.slug,
    });
    return change;
  });

const loadChange = (changeId: string) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const change = yield* kb.getChange(changeId);
    if (change === null) return yield* new KbChangeNotFound({ changeId });
    return change;
  });

/** Applies a proposed batch, unless any page moved on since it was built. */
export const acceptKbChange = (input: { readonly changeId: string; readonly decidedBy: string }) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const change = yield* loadChange(input.changeId);
    if (change.status !== "proposed") {
      return yield* new KbChangeNotPending({ changeId: change.id, status: change.status });
    }
    const revisions = yield* kb.listRevisions(change.id);
    const stale: string[] = [];
    for (const revision of revisions) {
      const current = yield* kb.getPage(change.projectId, revision.slug);
      if ((current?.version ?? 0) !== revision.baseVersion) stale.push(revision.slug);
    }
    if (stale.length > 0) return yield* new KbConflict({ slugs: stale });
    const at = yield* nowIso;
    yield* applyRevisions(change.projectId, change.actor, revisions, at);
    yield* kb.setChangeStatus(change.id, "accepted", input.decidedBy, at);
    yield* log({
      projectId: change.projectId,
      kind: "accept",
      summary: `Accepted: ${change.reason}`,
      actor: input.decidedBy,
      changeId: change.id,
    });
  });

export const rejectKbChange = (input: { readonly changeId: string; readonly decidedBy: string }) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const change = yield* loadChange(input.changeId);
    if (change.status !== "proposed") {
      return yield* new KbChangeNotPending({ changeId: change.id, status: change.status });
    }
    const at = yield* nowIso;
    yield* kb.setChangeStatus(change.id, "rejected", input.decidedBy, at);
    yield* log({
      projectId: change.projectId,
      kind: "reject",
      summary: `Rejected: ${change.reason}`,
      actor: input.decidedBy,
      changeId: change.id,
    });
  });

/**
 * Undoes an applied or accepted batch, all or nothing: when any of its pages was edited again
 * since, nothing is reverted and those pages are reported, so later edits are never lost.
 */
export const revertKbChange = (input: { readonly changeId: string; readonly decidedBy: string }) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const change = yield* loadChange(input.changeId);
    if (change.status !== "applied" && change.status !== "accepted") {
      return yield* new KbChangeNotPending({ changeId: change.id, status: change.status });
    }
    const revisions = yield* kb.listRevisions(change.id);
    const pages = new Map<string, KbPage | null>();
    const edited: string[] = [];
    for (const revision of revisions) {
      const current = yield* kb.getPage(change.projectId, revision.slug);
      pages.set(revision.slug, current);
      // Applying the batch left each page at baseVersion + 1; any later save moved it on.
      if (current === null || current.version !== revision.baseVersion + 1) {
        edited.push(revision.slug);
      }
    }
    if (edited.length > 0) return yield* new KbConflict({ slugs: edited });
    const at = yield* nowIso;
    for (const revision of revisions) {
      const current = pages.get(revision.slug)!;
      if (revision.bodyBefore === null) {
        yield* kb.deletePage(current.id);
      } else {
        yield* writePage({
          ...current,
          title: revision.titleBefore!,
          summary: revision.summaryBefore!,
          body: revision.bodyBefore,
          version: current.version + 1,
          updatedBy: input.decidedBy,
          updatedAt: at,
        });
      }
    }
    yield* kb.setChangeStatus(change.id, "reverted", input.decidedBy, at);
    yield* log({
      projectId: change.projectId,
      kind: "revert",
      summary: `Reverted: ${change.reason}`,
      actor: input.decidedBy,
      changeId: change.id,
    });
  });
