import {
  acceptKbChange,
  isLowRisk,
  kbIndex,
  kbListChanges,
  kbListLog,
  kbListPages,
  kbReadPage,
  kbSearch,
  parseLinks,
  proposeKbEdits,
  rejectKbChange,
  revertKbChange,
  saveKbPage,
} from "@project-os/core";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { makeTestLayer } from "./index.ts";

const edit = (slug: string, body = `About ${slug}.`) => ({
  slug,
  title: slug.toUpperCase(),
  summary: `Summary of ${slug}`,
  body,
});

const harness = () => {
  const t = makeTestLayer();
  const run = <A, E>(effect: Effect.Effect<A, E, any>) =>
    Effect.runPromise(effect.pipe(Effect.provide(t.layer)) as Effect.Effect<A, never, never>);
  return { run };
};

describe("parseLinks / isLowRisk", () => {
  it("finds distinct valid [[slug]] links in order", () => {
    expect(
      parseLinks("See [[b-page]], [[a]] and [[b-page]] again, not [[Bad Slug]] or [[x"),
    ).toEqual(["b-page", "a"]);
  });

  it("scans a body of repeated [[ in linear time", () => {
    const started = performance.now();
    expect(parseLinks("[[".repeat(200_000) + "\\")).toEqual([]);
    expect(parseLinks("[[".repeat(200_000) + "ok]]")).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("is low risk only when no edit touches an existing page", () => {
    expect(isLowRisk([edit("a"), edit("b")], new Set(["c"]))).toBe(true);
    expect(isLowRisk([edit("a"), edit("b")], new Set(["b"]))).toBe(false);
    expect(isLowRisk([edit("schema")], new Set())).toBe(false);
  });
});

describe("knowledge base use cases", () => {
  it("applies a batch that only adds pages, with links, index, search and log", async () => {
    const { run } = harness();
    const out = await run(
      Effect.gen(function* () {
        const proposed = yield* proposeKbEdits({
          projectId: "p1",
          reason: "Ingest export decision",
          sourceRef: "t1",
          edits: [edit("export", "Uses [[glossary]]."), edit("glossary")],
        });
        return {
          proposed,
          index: yield* kbIndex({ projectId: "p1" }),
          read: yield* kbReadPage({ projectId: "p1", slug: "glossary" }),
          found: yield* kbSearch({ projectId: "p1", query: "USES", limit: 5 }),
          pages: yield* kbListPages({ projectId: "p1" }),
          log: yield* kbListLog({ projectId: "p1" }),
          other: yield* kbIndex({ projectId: "p2" }),
        };
      }),
    );
    expect(out.proposed.applied).toBe(true);
    expect(out.proposed.change).toMatchObject({ status: "applied", actor: "llm", sourceRef: "t1" });
    expect(out.index.map((e) => e.slug)).toEqual(["export", "glossary"]);
    expect(out.read.backlinks).toEqual(["export"]);
    expect(out.read.page).toMatchObject({ version: 1, updatedBy: "llm" });
    expect(out.found.map((e) => e.slug)).toEqual(["export"]);
    expect(out.pages).toHaveLength(2);
    expect(out.log).toMatchObject([{ kind: "ingest", summary: "Applied: Ingest export decision" }]);
    expect(out.other).toEqual([]);
  });

  it("holds a batch that rewrites a page until an admin accepts it", async () => {
    const { run } = harness();
    const out = await run(
      Effect.gen(function* () {
        yield* saveKbPage({ projectId: "p1", actor: "admin1", ...edit("export", "Old.") });
        const proposed = yield* proposeKbEdits({
          projectId: "p1",
          reason: "Export now runs as a job",
          kind: "lint",
          edits: [edit("export", "New, see [[jobs]]."), edit("jobs")],
        });
        const before = yield* kbReadPage({ projectId: "p1", slug: "export" });
        const waiting = yield* kbListChanges({ projectId: "p1", status: "proposed", limit: 5 });
        yield* acceptKbChange({ changeId: proposed.change.id, decidedBy: "admin1" });
        const after = yield* kbReadPage({ projectId: "p1", slug: "export" });
        const jobs = yield* kbReadPage({ projectId: "p1", slug: "jobs" });
        return {
          proposed,
          before,
          waiting,
          after,
          jobs,
          log: yield* kbListLog({ projectId: "p1" }),
        };
      }),
    );
    expect(out.proposed.applied).toBe(false);
    expect(out.before.page.body).toBe("Old.");
    expect(out.waiting).toHaveLength(1);
    expect(out.waiting[0]!.revisions.map((r) => r.slug)).toEqual(["export", "jobs"]);
    expect(out.after.page).toMatchObject({ body: "New, see [[jobs]].", version: 2 });
    expect(out.jobs.backlinks).toEqual(["export"]);
    expect(out.log.map((e) => e.kind)).toEqual(["accept", "lint", "edit"]);
  });

  it("refuses to accept a batch that went stale, and nothing is written", async () => {
    const { run } = harness();
    const result = await run(
      Effect.gen(function* () {
        yield* saveKbPage({ projectId: "p1", actor: "a", ...edit("export", "Old.") });
        const proposed = yield* proposeKbEdits({
          projectId: "p1",
          reason: "r",
          edits: [edit("export", "LLM version.")],
        });
        yield* saveKbPage({ projectId: "p1", actor: "a", ...edit("export", "Human version.") });
        const accepted = yield* Effect.flip(
          acceptKbChange({ changeId: proposed.change.id, decidedBy: "a" }),
        );
        const page = yield* kbReadPage({ projectId: "p1", slug: "export" });
        return { accepted, page: page.page.body };
      }),
    );
    expect(result.accepted).toMatchObject({ _tag: "KbConflict", slugs: ["export"] });
    expect(result.page).toBe("Human version.");
  });

  it("rejects a proposed batch, once", async () => {
    const { run } = harness();
    const out = await run(
      Effect.gen(function* () {
        yield* saveKbPage({ projectId: "p1", actor: "a", ...edit("export") });
        const proposed = yield* proposeKbEdits({
          projectId: "p1",
          reason: "r",
          edits: [edit("export", "x")],
        });
        yield* rejectKbChange({ changeId: proposed.change.id, decidedBy: "a" });
        return {
          again: yield* Effect.flip(
            rejectKbChange({ changeId: proposed.change.id, decidedBy: "a" }),
          ),
          accept: yield* Effect.flip(
            acceptKbChange({ changeId: proposed.change.id, decidedBy: "a" }),
          ),
          revert: yield* Effect.flip(
            revertKbChange({ changeId: proposed.change.id, decidedBy: "a" }),
          ),
          missing: yield* Effect.flip(rejectKbChange({ changeId: "nope", decidedBy: "a" })),
          page: (yield* kbReadPage({ projectId: "p1", slug: "export" })).page.body,
        };
      }),
    );
    expect(out.again).toMatchObject({ _tag: "KbChangeNotPending", status: "rejected" });
    expect(out.accept).toMatchObject({ _tag: "KbChangeNotPending" });
    expect(out.revert).toMatchObject({ _tag: "KbChangeNotPending" });
    expect(out.missing).toMatchObject({ _tag: "KbChangeNotFound", changeId: "nope" });
    expect(out.page).toBe("About export.");
  });

  it("reverts a batch: restores edited pages, removes created ones", async () => {
    const { run } = harness();
    const out = await run(
      Effect.gen(function* () {
        yield* saveKbPage({ projectId: "p1", actor: "a", ...edit("export", "Old.") });
        const proposed = yield* proposeKbEdits({
          projectId: "p1",
          reason: "r",
          edits: [edit("export", "New [[jobs]]."), edit("jobs")],
        });
        yield* acceptKbChange({ changeId: proposed.change.id, decidedBy: "a" });
        yield* revertKbChange({ changeId: proposed.change.id, decidedBy: "admin2" });
        return {
          page: (yield* kbReadPage({ projectId: "p1", slug: "export" })).page,
          jobs: yield* Effect.flip(kbReadPage({ projectId: "p1", slug: "jobs" })),
          links: (yield* kbListPages({ projectId: "p1" })).map((p) => p.slug),
          status: (yield* kbListChanges({ projectId: "p1", limit: 1 }))[0]!.change,
        };
      }),
    );
    expect(out.page).toMatchObject({
      body: "Old.",
      version: 3,
      updatedBy: "admin2",
      title: "EXPORT",
    });
    expect(out.jobs).toMatchObject({ _tag: "KbPageNotFound", slug: "jobs" });
    expect(out.links).toEqual(["export"]);
    expect(out.status).toMatchObject({ status: "reverted", decidedBy: "admin2" });
  });

  it("refuses to revert when a page was edited since, or is gone, leaving everything as is", async () => {
    const { run } = harness();
    const out = await run(
      Effect.gen(function* () {
        const applied = yield* proposeKbEdits({
          projectId: "p1",
          reason: "r",
          edits: [edit("a"), edit("b")],
        });
        yield* saveKbPage({ projectId: "p1", actor: "a", ...edit("a", "Edited by a person.") });
        const refused = yield* Effect.flip(
          revertKbChange({ changeId: applied.change.id, decidedBy: "a" }),
        );
        return { refused, pages: (yield* kbListPages({ projectId: "p1" })).length };
      }),
    );
    expect(out.refused).toMatchObject({ _tag: "KbConflict", slugs: ["a"] });
    expect(out.pages).toBe(2);
  });

  it("refuses a page name that isn't a slug, or is the generated index", async () => {
    const { run } = harness();
    const out = await run(
      Effect.gen(function* () {
        const save = (slug: string) =>
          Effect.flip(saveKbPage({ projectId: "p1", actor: "a", ...edit(slug) }));
        return {
          spaced: yield* save("Bad Slug"),
          index: yield* save("index"),
          pages: (yield* kbListPages({ projectId: "p1" })).length,
        };
      }),
    );
    expect(out.spaced).toMatchObject({ _tag: "KbEditInvalid" });
    expect(out.index.message).toContain("generated index");
    expect(out.pages).toBe(0);
  });

  it("refuses to revert when only a page's title was edited since", async () => {
    const { run } = harness();
    const out = await run(
      Effect.gen(function* () {
        const applied = yield* proposeKbEdits({ projectId: "p1", reason: "r", edits: [edit("a")] });
        yield* saveKbPage({ projectId: "p1", actor: "a", ...edit("a"), title: "Renamed" });
        return yield* Effect.flip(revertKbChange({ changeId: applied.change.id, decidedBy: "a" }));
      }),
    );
    expect(out).toMatchObject({ _tag: "KbConflict", slugs: ["a"] });
  });

  it("saves an admin edit as its own applied batch and checks the expected version", async () => {
    const { run } = harness();
    const out = await run(
      Effect.gen(function* () {
        const first = yield* saveKbPage({
          projectId: "p1",
          actor: "admin1",
          expectedVersion: 0,
          ...edit("glossary"),
        });
        const stale = yield* Effect.flip(
          saveKbPage({ projectId: "p1", actor: "admin2", expectedVersion: 0, ...edit("glossary") }),
        );
        const second = yield* saveKbPage({
          projectId: "p1",
          actor: "admin2",
          expectedVersion: 1,
          ...edit("glossary", "v2"),
        });
        return {
          first,
          stale,
          second,
          page: (yield* kbReadPage({ projectId: "p1", slug: "glossary" })).page,
        };
      }),
    );
    expect(out.first).toMatchObject({
      status: "applied",
      actor: "admin1",
      reason: "Edited glossary",
    });
    expect(out.stale).toMatchObject({ _tag: "KbConflict", slugs: ["glossary"] });
    expect(out.second.id).not.toBe(out.first.id);
    expect(out.page).toMatchObject({ version: 2, body: "v2", updatedBy: "admin2" });
  });

  it("rejects a batch naming a page twice", async () => {
    const { run } = harness();
    const error = await run(
      Effect.flip(proposeKbEdits({ projectId: "p1", reason: "r", edits: [edit("a"), edit("a")] })),
    );
    expect(error).toMatchObject({ _tag: "KbEditInvalid" });
  });

  it("fails to read an unknown page", async () => {
    const { run } = harness();
    const error = await run(Effect.flip(kbReadPage({ projectId: "p1", slug: "nope" })));
    expect(error).toMatchObject({ _tag: "KbPageNotFound", projectId: "p1", slug: "nope" });
  });
});
