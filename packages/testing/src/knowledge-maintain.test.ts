import {
  DEFAULT_KNOWLEDGE_MAINTAIN,
  kbIndex,
  kbListChanges,
  kbListLog,
  kbReadPage,
  KeyValueStore,
  MAX_BODY,
  MAX_READ_CHARS,
  MAX_READ_PAGES,
  pagesToRead,
  MAX_EDITS,
  maintainKnowledge,
  ProjectRepository,
  type Project,
  sanitizeEdits,
  saveKbPage,
  writeMemory,
} from "@project-os/core";
import type { KbPage } from "@project-os/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { makeTestLayer, makeWikiMaintainerRecording } from "./index.ts";

const T = "2026-12-03T00:00:00.000Z";

const project = (over: Partial<Project> = {}): Project => ({
  id: "p1",
  orgId: "o1",
  name: "Acme",
  slug: null,
  customInstructions: "Web shop",
  defaultResponseChannelId: null,
  channelDigest: true,
  channelDigestNotify: false,
  knowledgeMaintain: true,
  status: "active",
  createdBy: null,
  createdAt: T,
  updatedAt: T,
  ...over,
});

const harness = (options?: Parameters<typeof makeWikiMaintainerRecording>[0]) => {
  const wiki = makeWikiMaintainerRecording(options);
  const t = makeTestLayer({ now: new Date("2026-12-03T12:00:00.000Z"), wiki });
  const run = <A, E>(effect: Effect.Effect<A, E, any>) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const projects = yield* ProjectRepository;
        yield* projects.insert(project());
        return yield* effect;
      }).pipe(Effect.provide(t.layer)) as Effect.Effect<A, never, never>,
    );
  return { run, wiki, ...t };
};

const note = (title: string, content = `${title} details`) =>
  writeMemory({ projectId: "p1", type: "note", title, content });

describe("sanitizeEdits", () => {
  const edit = (slug: string, body = "Body.") => ({ slug, title: "T", summary: "S", body });

  it("drops invalid, generated, schema, repeated, empty, oversized and unchanged edits", () => {
    const kept = sanitizeEdits(
      [
        edit("Bad Slug"),
        edit("index"),
        edit("schema"),
        edit("a"),
        edit("a", "Other."),
        { ...edit("blank"), title: " " },
        edit("empty", "  "),
        edit("huge", "x".repeat(MAX_BODY + 1)),
        edit("same", "Same."),
        { slug: "tidy", title: " Title ", summary: "one\nline", body: " Text. " },
      ],
      new Map([["same", "Same.\n"]]),
    );
    expect(kept).toEqual([
      edit("a"),
      { slug: "tidy", title: "Title", summary: "one line", body: "Text." },
    ]);
  });

  it("drops a rewrite of a page the model was not shown", () => {
    const kept = sanitizeEdits(
      [
        { slug: "hidden", title: "H", summary: "", body: "New." },
        { slug: "shown", title: "S", summary: "", body: "New." },
      ],
      new Map([
        ["hidden", "Old."],
        ["shown", "Old."],
      ]),
      new Set(["hidden"]),
    );
    expect(kept.map((e) => e.slug)).toEqual(["shown"]);
  });

  it("keeps at most MAX_EDITS pages", () => {
    const many = Array.from({ length: MAX_EDITS + 5 }, (_, i) => edit(`page-${i}`));
    expect(sanitizeEdits(many, new Map())).toHaveLength(MAX_EDITS);
  });
});

describe("maintainKnowledge", () => {
  it("ignores projects that have it off, and archived ones", async () => {
    const { run, wiki } = harness();
    const runs = await run(
      Effect.gen(function* () {
        const projects = yield* ProjectRepository;
        yield* projects.update(project({ knowledgeMaintain: false }));
        yield* projects.insert(project({ id: "p2", status: "archived" }));
        yield* note("A decision");
        return yield* maintainKnowledge();
      }),
    );
    expect(runs).toEqual([]);
    expect(wiki.ingests).toEqual([]);
  });

  it("files unread memory into new pages that apply at once, then reads nothing twice", async () => {
    const { run, wiki } = harness();
    const out = await run(
      Effect.gen(function* () {
        const first = yield* note("Export is a job");
        yield* note("Billing runs monthly");
        const one = yield* maintainKnowledge();
        const two = yield* maintainKnowledge();
        return {
          first,
          one,
          two,
          index: yield* kbIndex({ projectId: "p1" }),
          log: yield* kbListLog({ projectId: "p1" }),
          changes: yield* kbListChanges({ projectId: "p1" }),
        };
      }),
    );
    expect(out.one).toEqual([{ projectId: "p1", ingested: 2, proposed: 2, linted: false }]);
    expect(out.two).toEqual([{ projectId: "p1", ingested: 0, proposed: 0, linted: true }]);
    expect(out.index.map((e) => e.slug)).toEqual(["billing-runs-monthly", "export-is-a-job"]);
    expect(out.changes).toHaveLength(1);
    expect(out.changes[0]!.change).toMatchObject({ status: "applied", actor: "llm" });
    expect(out.changes[0]!.change.sourceRef).toContain(out.first.id);
    expect(out.log[0]).toMatchObject({ kind: "ingest" });
    expect(wiki.ingests).toHaveLength(1);
    expect(wiki.ingests[0]).toMatchObject({ projectName: "Acme", projectContext: "Web shop" });
    expect(wiki.ingests[0]!.entries.map((e) => e.title)).toEqual([
      "Export is a job",
      "Billing runs monthly",
    ]);
  });

  it("reads a batch at a time, oldest first, so turning it on backfills", async () => {
    const { run, wiki } = harness();
    const runs = await run(
      Effect.gen(function* () {
        for (const n of [1, 2, 3, 4, 5]) yield* note(`Entry ${n}`);
        const config = { ...DEFAULT_KNOWLEDGE_MAINTAIN, batchSize: 2 };
        return [yield* maintainKnowledge(config), yield* maintainKnowledge(config)];
      }),
    );
    expect(runs.map(([r]) => r!.ingested)).toEqual([2, 2]);
    expect(wiki.ingests.map((c) => c.entries.map((e) => e.title))).toEqual([
      ["Entry 1", "Entry 2"],
      ["Entry 3", "Entry 4"],
    ]);
  });

  it("holds a rewrite of an existing page as a proposal, and drops what the model should not write", async () => {
    const { run } = harness({
      ingest: (input) => ({
        reason: "",
        ...(input.canRead && { read: ["export"] }),
        edits: [
          { slug: "export", title: "Export", summary: "s", body: "Now a job." },
          { slug: "index", title: "Index", summary: "s", body: "no" },
          { slug: "decisions", title: "Decisions", summary: "s", body: "- Export is a job" },
        ],
      }),
    });
    const out = await run(
      Effect.gen(function* () {
        yield* saveKbPage({
          projectId: "p1",
          actor: "admin1",
          slug: "export",
          title: "Export",
          summary: "s",
          body: "Old.",
        });
        yield* note("Export decision");
        const runs = yield* maintainKnowledge();
        return {
          runs,
          page: (yield* kbReadPage({ projectId: "p1", slug: "export" })).page.body,
          changes: yield* kbListChanges({ projectId: "p1", status: "proposed" }),
        };
      }),
    );
    expect(out.runs[0]).toMatchObject({ ingested: 1, proposed: 2 });
    expect(out.page).toBe("Old.");
    expect(out.changes).toHaveLength(1);
    expect(out.changes[0]!.change.reason).toBe("Filed new memory entries");
    expect(out.changes[0]!.revisions.map((r) => r.slug)).toEqual(["export", "decisions"]);
  });

  it("marks entries read even when they change no page", async () => {
    const { run, wiki } = harness({ ingest: () => ({ reason: "nothing", edits: [] }) });
    const runs = await run(
      Effect.gen(function* () {
        yield* note("Small talk");
        return [yield* maintainKnowledge(), yield* maintainKnowledge()];
      }),
    );
    expect(runs.map(([r]) => r!.ingested)).toEqual([1, 0]);
    expect(wiki.ingests).toHaveLength(1);
  });

  it("keeps entries unread when the model fails, and waits before trying again", async () => {
    const { run, wiki } = harness({ fail: "model down" });
    const runs = await run(
      Effect.gen(function* () {
        yield* note("Decision");
        return [yield* maintainKnowledge(), yield* maintainKnowledge()];
      }),
    );
    expect(runs[0]).toEqual([
      { projectId: "p1", ingested: 0, proposed: 0, linted: false, error: "model down" },
    ]);
    expect(runs[1]).toEqual([]);
    expect(wiki.ingests).toHaveLength(1);
  });

  it("skips a project whose previous run still holds the lock", async () => {
    const { run, wiki } = harness();
    const runs = await run(
      Effect.gen(function* () {
        yield* note("Decision");
        const kv = yield* KeyValueStore;
        yield* kv.set("kb:lock:p1", "1", { ttlSeconds: 300 });
        return yield* maintainKnowledge();
      }),
    );
    expect(runs).toEqual([]);
    expect(wiki.ingests).toHaveLength(0);
  });

  it("shows only the glossary and the page list, then the pages the model asks to read", async () => {
    const { run, wiki } = harness({
      ingest: (input) =>
        input.canRead
          ? { reason: "", edits: [], read: ["billing", "nope", "schema"] }
          : {
              reason: "Billing is yearly now",
              edits: [
                { slug: "billing", title: "Billing", summary: "s", body: "Yearly." },
                { slug: "customer", title: "Customer", summary: "s", body: "Unseen rewrite." },
              ],
            },
    });
    const out = await run(
      Effect.gen(function* () {
        const page = (slug: string, body: string) =>
          saveKbPage({ projectId: "p1", actor: "a", slug, title: slug, summary: "", body });
        yield* page("glossary", "**Plan**: what a customer pays for.");
        yield* page("billing", "Monthly.");
        yield* page("customer", "Pays monthly.");
        yield* page("schema", "Short pages.");
        yield* note("Billing changed to yearly");
        yield* maintainKnowledge();
        return yield* kbListChanges({ projectId: "p1", status: "proposed" });
      }),
    );
    expect(wiki.ingests).toHaveLength(2);
    expect(wiki.ingests[0]).toMatchObject({ canRead: true, schema: "Short pages." });
    expect(wiki.ingests[0]!.pages.map((p) => p.slug)).toEqual(["glossary"]);
    expect(wiki.ingests[0]!.others.map((p) => p.slug).toSorted()).toEqual(["billing", "customer"]);
    // Only the existing page it asked for is added; it can't rewrite a page it never read.
    expect(wiki.ingests[1]).toMatchObject({ canRead: false });
    expect(wiki.ingests[1]!.pages.map((p) => p.slug)).toEqual(["glossary", "billing"]);
    expect(out.flatMap((c) => c.revisions.map((r) => r.slug))).toEqual(["billing"]);
  });

  it("reads at most MAX_READ_PAGES pages within MAX_READ_CHARS", () => {
    const page = (slug: string, size: number) =>
      ({ slug, body: "x".repeat(size) }) as unknown as KbPage;
    const pages = new Map(
      [...Array.from({ length: 12 }, (_, i) => page(`p${i}`, 1)), page("big", MAX_READ_CHARS)].map(
        (p) => [p.slug, p],
      ),
    );
    const shown = [pages.get("p0")!];
    const read = pagesToRead(["p0", ...pages.keys()], pages, shown);
    expect(read.map((p) => p.slug)).toEqual([
      "p1",
      "p2",
      "p3",
      "p4",
      "p5",
      "p6",
      "p7",
      "p8",
      "p9",
      "p10",
    ]);
    expect(read).toHaveLength(MAX_READ_PAGES);
    expect(pagesToRead(["big", "p1"], pages, []).map((p) => p.slug)).toEqual(["big"]);
  });

  it("lints a project with two pages once a week, proposing rewrites and leaving the schema out", async () => {
    const { run, wiki } = harness({
      // Reads the two pages first, then fixes one.
      lint: (input) =>
        input.canRead
          ? { reason: "", edits: [], read: ["billing", "customer"] }
          : {
              reason: "Billing page contradicts the customer page",
              edits: [{ slug: "billing", title: "Billing", summary: "s", body: "Fixed." }],
            },
    });
    const page = (slug: string, body: string) =>
      saveKbPage({ projectId: "p1", actor: "a", slug, title: slug, summary: "", body });
    const out = await run(
      Effect.gen(function* () {
        yield* page("billing", "Monthly.");
        const alone = yield* maintainKnowledge();
        yield* page("customer", "Pays yearly.");
        yield* page("schema", "Write short pages.");
        const first = yield* maintainKnowledge();
        const second = yield* maintainKnowledge();
        const weekly = yield* maintainKnowledge({ ...DEFAULT_KNOWLEDGE_MAINTAIN, lintEveryMs: 0 });
        return {
          alone,
          first,
          second,
          weekly,
          proposed: yield* kbListChanges({ projectId: "p1", status: "proposed" }),
        };
      }),
    );
    expect(out.alone).toEqual([{ projectId: "p1", ingested: 0, proposed: 0, linted: false }]);
    expect(out.first[0]).toMatchObject({ linted: true, proposed: 1 });
    expect(out.second[0]).toMatchObject({ linted: false });
    expect(out.weekly[0]).toMatchObject({ linted: true });
    expect(wiki.lints).toHaveLength(4);
    expect(wiki.lints[0]!.schema).toBe("Write short pages.");
    expect(wiki.lints[0]!.pages).toEqual([]);
    expect(wiki.lints[0]!.others.map((p) => p.slug).toSorted()).toEqual(["billing", "customer"]);
    expect(wiki.lints[1]!.pages.map((p) => p.slug)).toEqual(["billing", "customer"]);
    expect(wiki.lints[1]!.canRead).toBe(false);
    expect(out.proposed[0]!.change).toMatchObject({
      reason: "Billing page contradicts the customer page",
      actor: "llm",
    });
  });

  it("falls back to a plain reason for a lint pass, and does not repeat a rejected pass", async () => {
    const { run } = harness({
      lint: () => ({
        reason: " ",
        edits: [{ slug: "new-page", title: "New", summary: "s", body: "Missing page." }],
      }),
    });
    const changes = await run(
      Effect.gen(function* () {
        for (const slug of ["a", "b"]) {
          yield* saveKbPage({
            projectId: "p1",
            actor: "x",
            slug,
            title: slug,
            summary: "",
            body: "x",
          });
        }
        yield* maintainKnowledge();
        return yield* kbListChanges({ projectId: "p1", status: "applied" });
      }),
    );
    expect(changes.map((c) => c.change.reason)).toContain("Lint pass");
  });

  it("leaves the lint for a run with nothing to read", async () => {
    const { run } = harness();
    const out = await run(
      Effect.gen(function* () {
        for (const slug of ["a", "b"]) {
          yield* saveKbPage({
            projectId: "p1",
            actor: "x",
            slug,
            title: slug,
            summary: "",
            body: "x",
          });
        }
        yield* note("Fact");
        return yield* maintainKnowledge();
      }),
    );
    expect(out[0]).toMatchObject({ ingested: 1, linted: false });
  });
});
