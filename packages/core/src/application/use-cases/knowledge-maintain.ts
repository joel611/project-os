import { KB_SLUG_PATTERN, type KbEdit, type KbPage, type MemoryEntry } from "@project-os/contracts";
import { Effect } from "effect";
import type { Project } from "../../domain/project/index.ts";
import {
  Clock,
  KeyValueStore,
  type KbMaintainerContext,
  type KbMaintainerError,
  type KbProposal,
  KnowledgeBaseRepository,
  MemoryRepository,
  ProjectRepository,
  WikiMaintainer,
} from "../ports/index.ts";
import { KB_INDEX_SLUG, KB_SCHEMA_SLUG } from "../../domain/knowledge-base/index.ts";
import { proposeKbEdits } from "./knowledge-base.ts";

export interface KnowledgeMaintainConfig {
  /** Most memory entries one ingest reads; the rest wait for the next run. */
  readonly batchSize: number;
  /** A project is linted this often, once it has at least two pages. */
  readonly lintEveryMs: number;
  /** After a failed pass, wait this long before trying that project again. */
  readonly retryAfterMs: number;
}

export const DEFAULT_KNOWLEDGE_MAINTAIN: KnowledgeMaintainConfig = {
  batchSize: 20,
  lintEveryMs: 7 * 24 * 60 * 60_000,
  retryAfterMs: 15 * 60_000,
};

/** The most pages one pass may write, and the longest page body it may write. */
export const MAX_EDITS = 10;
export const MAX_BODY = 20_000;
/** The most pages the model may ask to read in one pass, and their total size in characters. */
export const MAX_READ_PAGES = 10;
export const MAX_READ_CHARS = 60_000;

const KB_GLOSSARY_SLUG = "glossary";

/** The pages a read request names that exist and aren't shown yet, within the limits. */
export const pagesToRead = (
  slugs: ReadonlyArray<string>,
  pages: ReadonlyMap<string, KbPage>,
  shown: ReadonlyArray<KbPage>,
): ReadonlyArray<KbPage> => {
  const picked: KbPage[] = [];
  let budget = MAX_READ_CHARS;
  for (const slug of new Set(slugs)) {
    const page = pages.get(slug);
    if (page === undefined || slug === KB_SCHEMA_SLUG || shown.includes(page)) continue;
    if (picked.length === MAX_READ_PAGES || page.body.length > budget) continue;
    picked.push(page);
    budget -= page.body.length;
  }
  return picked;
};

/**
 * What the model proposed, made safe: valid slugs only (not the generated `index` or the
 * people's `schema`), no page named twice, no edit that leaves a page unchanged, no rewrite of a
 * page it was not shown (`hidden`), bounded in number and size.
 */
export const sanitizeEdits = (
  edits: ReadonlyArray<KbEdit>,
  existing: ReadonlyMap<string, string>,
  hidden: ReadonlySet<string> = new Set(),
): ReadonlyArray<KbEdit> => {
  const seen = new Set<string>();
  const kept: KbEdit[] = [];
  for (const edit of edits) {
    const body = edit.body.trim();
    if (
      !KB_SLUG_PATTERN.test(edit.slug) ||
      edit.slug === KB_INDEX_SLUG ||
      edit.slug === KB_SCHEMA_SLUG ||
      hidden.has(edit.slug) ||
      seen.has(edit.slug) ||
      edit.title.trim() === "" ||
      body === "" ||
      body.length > MAX_BODY ||
      existing.get(edit.slug)?.trim() === body
    )
      continue;
    seen.add(edit.slug);
    kept.push({
      slug: edit.slug,
      title: edit.title.trim(),
      summary: edit.summary.replaceAll("\n", " ").trim(),
      body,
    });
  }
  return kept.slice(0, MAX_EDITS);
};

export interface MaintainRun {
  readonly projectId: string;
  /** Memory entries read by this run's ingest. */
  readonly ingested: number;
  /** Pages proposed by this run's ingest and lint together. */
  readonly proposed: number;
  readonly linted: boolean;
  readonly error?: string;
}

const entrySummary = (e: MemoryEntry) => ({
  id: e.id,
  type: e.type,
  title: e.title,
  content: e.content,
});

const maintainProject = (project: Project, config: KnowledgeMaintainConfig, nowMs: number) =>
  Effect.gen(function* () {
    const kb = yield* KnowledgeBaseRepository;
    const memory = yield* MemoryRepository;
    const maintainer = yield* WikiMaintainer;
    const kv = yield* KeyValueStore;
    const at = new Date(nowMs).toISOString();

    /**
     * Progressive loading: the model first sees the glossary and every other page by name, and
     * may ask once to read some pages in full before it answers. It can rewrite only pages it
     * was shown; `hidden` is the rest.
     */
    const consult = (
      call: (context: KbMaintainerContext) => Effect.Effect<KbProposal, KbMaintainerError>,
    ) =>
      Effect.gen(function* () {
        const all = yield* kb.listPages(project.id);
        const bySlug = new Map(all.map((p) => [p.slug, p]));
        const schema = bySlug.get(KB_SCHEMA_SLUG)?.body ?? "";
        const glossary = bySlug.get(KB_GLOSSARY_SLUG);
        const listed = all
          .filter((p) => p.slug !== KB_SCHEMA_SLUG)
          .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        const contextWith = (shown: ReadonlyArray<KbPage>, canRead: boolean) => ({
          projectName: project.name,
          projectContext: project.customInstructions,
          schema,
          pages: shown,
          others: listed
            .filter((p) => !shown.includes(p))
            .map((p) => ({ slug: p.slug, title: p.title, summary: p.summary })),
          canRead,
        });
        let shown: KbPage[] = glossary ? [glossary] : [];
        let proposal = yield* call(contextWith(shown, true));
        if (proposal.read !== undefined) {
          shown = [...shown, ...pagesToRead(proposal.read, bySlug, shown)];
          proposal = yield* call(contextWith(shown, false));
        }
        const seen = new Set(shown.map((p) => p.slug));
        return {
          proposal,
          bodies: new Map(all.map((p) => [p.slug, p.body])),
          hidden: new Set(all.map((p) => p.slug).filter((slug) => !seen.has(slug))),
          pageCount: all.length,
        };
      });

    let proposed = 0;
    const entries = yield* memory.listUningested(project.id, config.batchSize);
    if (entries.length > 0) {
      const { proposal, bodies, hidden } = yield* consult((context) =>
        maintainer.ingest({ ...context, entries: entries.map(entrySummary) }),
      );
      const edits = sanitizeEdits(proposal.edits, bodies, hidden);
      if (edits.length > 0) {
        yield* proposeKbEdits({
          projectId: project.id,
          reason: proposal.reason.trim() || "Filed new memory entries",
          sourceRef: entries.map((e) => e.id).join(","),
          kind: "ingest",
          edits,
        });
        proposed += edits.length;
      }
      // Read, whether or not they changed a page: most entries are not worth one.
      yield* memory.markIngested(
        entries.map((e) => e.id),
        at,
      );
    }

    // Lint waits for a run with nothing to ingest, so it never reads pages that were just written.
    let linted = false;
    const lastLint = yield* kv.get(`kb:lint:${project.id}`);
    if (
      entries.length === 0 &&
      (lastLint === undefined || nowMs - Date.parse(lastLint) >= config.lintEveryMs)
    ) {
      const pageCount = (yield* kb.listPages(project.id)).length;
      if (pageCount >= 2) {
        const { proposal, bodies, hidden } = yield* consult(maintainer.lint);
        const edits = sanitizeEdits(proposal.edits, bodies, hidden);
        if (edits.length > 0) {
          yield* proposeKbEdits({
            projectId: project.id,
            reason: proposal.reason.trim() || "Lint pass",
            kind: "lint",
            edits,
          });
          proposed += edits.length;
        }
        yield* kv.set(`kb:lint:${project.id}`, at);
        linted = true;
      }
    }
    return { projectId: project.id, ingested: entries.length, proposed, linted } as MaintainRun;
  });

/**
 * The Knowledge Base maintainer's pass, run every minute: for each project with
 * `knowledgeMaintain` on, files the memory entries it has not read into pages (a batch at a
 * time, oldest first, so turning it on backfills) and, once a week and on a run with nothing
 * left to read, lints the pages. Edits go
 * through `proposeKbEdits`: new pages apply at once, rewrites wait for an admin. A failed pass
 * is retried after `retryAfterMs`.
 */
export const maintainKnowledge = (config: KnowledgeMaintainConfig = DEFAULT_KNOWLEDGE_MAINTAIN) =>
  Effect.gen(function* () {
    const kv = yield* KeyValueStore;
    const nowMs = (yield* Effect.flatMap(Clock, (c) => c.now)).getTime();
    const projects = (yield* Effect.flatMap(ProjectRepository, (r) => r.list)).filter(
      (p) => p.knowledgeMaintain && p.status === "active",
    );
    const runs: MaintainRun[] = [];
    for (const project of projects) {
      if (yield* kv.get(`kb:retry:${project.id}`)) continue;
      const locked = yield* kv.setIfAbsent(`kb:lock:${project.id}`, "1", { ttlSeconds: 300 });
      if (!locked) continue;
      const run = yield* maintainProject(project, config, nowMs).pipe(
        Effect.catchTag("KbMaintainerError", (e) =>
          Effect.gen(function* () {
            yield* Effect.logWarning(
              `knowledge base maintainer failed for ${project.id}`,
              e.message,
            );
            yield* kv.set(`kb:retry:${project.id}`, "1", {
              ttlSeconds: Math.max(60, Math.round(config.retryAfterMs / 1000)),
            });
            return {
              projectId: project.id,
              ingested: 0,
              proposed: 0,
              linted: false,
              error: e.message,
            } as MaintainRun;
          }),
        ),
        Effect.ensuring(kv.delete(`kb:lock:${project.id}`)),
      );
      runs.push(run);
    }
    return runs;
  });
