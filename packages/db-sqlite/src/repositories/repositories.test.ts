import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AuditEntry,
  ChannelMessage,
  EmailItem,
  MemoryEntry,
  Run,
} from "@project-os/contracts";
import {
  AuditLogRepository,
  ChannelMessageRepository,
  EmailRepository,
  KnowledgeBaseRepository,
  MemoryRepository,
  ProjectRepository,
  ProjectSourceRepository,
  RunRepository,
  SkillRepository,
  TicketRepository,
  WorkerRepository,
  type KbChange,
  type KbLogEntry,
  type KbPage,
  type KbRevision,
  type Project,
  type ProjectSource,
  type Ticket,
  type TicketEvent,
} from "@project-os/core";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { Effect, Exit, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";
import * as schema from "../schema/index.ts";
import { DrizzleSqlite, SqliteRepositories } from "./index.ts";

const T0 = "2026-11-04T00:00:00.000Z";
const T1 = "2026-11-04T00:01:00.000Z";
const T2 = "2026-11-04T00:02:00.000Z";

const makeDb = () => {
  const sqlite = new Database(":memory:");
  sqlite.run("PRAGMA foreign_keys = ON");
  const db = drizzle({ client: sqlite });
  migrate(db, { migrationsFolder: new URL("../../migrations", import.meta.url).pathname });
  db.insert(schema.orgs).values({ id: "o1", name: "Org", createdAt: T0 }).run();
  return db;
};

const reposOf = (db: ReturnType<typeof makeDb>) =>
  SqliteRepositories.pipe(Layer.provide(DrizzleSqlite.from(db)));

/** Fresh in-memory db per call, repos provided. */
const run = <A, E>(
  program: Effect.Effect<
    A,
    E,
    | TicketRepository
    | ProjectRepository
    | ProjectSourceRepository
    | MemoryRepository
    | WorkerRepository
    | ChannelMessageRepository
    | AuditLogRepository
    | SkillRepository
    | RunRepository
    | EmailRepository
    | KnowledgeBaseRepository
  >,
  db = makeDb(),
) => Effect.runPromise(program.pipe(Effect.provide(reposOf(db))));

const project = (over: Partial<Project> = {}): Project => ({
  id: "p1",
  orgId: "o1",
  name: "Proj",
  slug: null,
  customInstructions: "",
  defaultResponseChannelId: null,
  channelDigest: true,
  channelDigestNotify: false,
  knowledgeMaintain: false,
  status: "active",
  createdBy: null,
  createdAt: T0,
  updatedAt: T0,
  ...over,
});

const source = (over: Partial<ProjectSource> = {}): ProjectSource => ({
  id: "s1",
  projectId: "p1",
  type: "discord_channel",
  externalId: "chan-1",
  name: "#general",
  alias: `src-${over.id ?? "s1"}`,
  description: null,
  direction: "both",
  isDefaultResponse: false,
  config: { a: 1 },
  status: "active",
  connectedBy: null,
  createdAt: T0,
  updatedAt: T0,
  ...over,
});

const ticket = (over: Partial<Ticket> = {}): Ticket => ({
  id: "t1",
  projectId: "p1",
  status: "assigned",
  title: "x",
  intent: null,
  inputSummary: "x",
  priority: null,
  workerType: "local",
  workerId: "w1",
  requester: null,
  result: null,
  error: null,
  createdAt: T0,
  assignedAt: T0,
  startedAt: null,
  lastActivityAt: T0,
  completedAt: null,
  updatedAt: T0,
  ...over,
});

const event = (over: Partial<TicketEvent> = {}): TicketEvent => ({
  id: "e1",
  ticketId: "t1",
  type: "comment",
  actor: "worker",
  actorId: "w1",
  body: "hi",
  payload: { pct: 5 },
  createdAt: T1,
  ...over,
});

const memory = (over: Partial<MemoryEntry> = {}): MemoryEntry => ({
  id: "m1",
  projectId: "p1",
  ticketId: null,
  type: "note",
  title: "Title",
  content: "Body",
  sourceMetadata: { k: "v" },
  createdBy: null,
  createdAt: T0,
  ...over,
});

const seeded = Effect.gen(function* () {
  yield* (yield* ProjectRepository).insert(project());
});

describe("ProjectRepository", () => {
  it("round-trips and reports not found", async () => {
    const { got, all, miss } = await run(
      Effect.gen(function* () {
        const repo = yield* ProjectRepository;
        yield* repo.insert(project());
        return {
          got: yield* repo.get("p1"),
          all: yield* repo.list,
          miss: yield* Effect.flip(repo.get("nope")),
        };
      }),
    );
    expect(got).toEqual(project());
    expect(all).toHaveLength(1);
    expect(miss._tag).toBe("ProjectNotFound");
  });

  it("updates a project and reports not found", async () => {
    const { updated, miss } = await run(
      Effect.gen(function* () {
        const repo = yield* ProjectRepository;
        yield* repo.insert(project());
        return {
          updated: yield* repo.update(project({ name: "Renamed" })),
          miss: yield* Effect.flip(repo.update(project({ id: "nope" }))),
        };
      }),
    );
    expect(updated.name).toBe("Renamed");
    expect(miss._tag).toBe("ProjectNotFound");
  });
});

describe("ProjectSourceRepository", () => {
  it("enforces unique (type, external_id)", async () => {
    const err = await run(
      Effect.gen(function* () {
        yield* seeded;
        yield* (yield* ProjectRepository).insert(project({ id: "p2" }));
        const repo = yield* ProjectSourceRepository;
        yield* repo.insert(source());
        return yield* Effect.flip(repo.insert(source({ id: "s2", projectId: "p2" })));
      }),
    );
    expect(err).toMatchObject({ _tag: "SourceAlreadyLinked", projectId: "p1" });
  });

  it("finds by external id, lists by project, preserves config JSON", async () => {
    const { found, none, list } = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* ProjectSourceRepository;
        yield* repo.insert(source());
        return {
          found: yield* repo.findByExternal("discord_channel", "chan-1"),
          none: yield* repo.findByExternal("email_address", "chan-1"),
          list: yield* repo.listByProject("p1"),
        };
      }),
    );
    expect(found).toEqual(source());
    expect(none).toBeUndefined();
    expect(list).toHaveLength(1);
  });

  it("keeps at most one default response per project", async () => {
    const { a, b, all, dbError } = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* ProjectSourceRepository;
        yield* repo.insert(source({ id: "a", externalId: "1" }));
        yield* repo.insert(source({ id: "b", externalId: "2" }));
        const a = yield* repo.setDefaultResponse("p1", "a");
        const b = yield* repo.setDefaultResponse("p1", "b");
        const all = yield* repo.listByProject("p1");
        // Direct insert of a second default is rejected by the partial unique index.
        const dbError = yield* Effect.exit(
          repo.insert(source({ id: "c", externalId: "3", isDefaultResponse: true })),
        );
        return { a, b, all, dbError };
      }),
    );
    expect(a.isDefaultResponse).toBe(true);
    expect(b.isDefaultResponse).toBe(true);
    expect(all.filter((s) => s.isDefaultResponse).map((s) => s.id)).toEqual(["b"]);
    // Inserting "c" as default while "b" is default must not succeed.
    expect(Exit.isFailure(dbError)).toBe(true);
  });

  it("keeps aliases unique per project, not across projects", async () => {
    const { taken, elsewhere } = await run(
      Effect.gen(function* () {
        yield* seeded;
        yield* (yield* ProjectRepository).insert(project({ id: "p2" }));
        const repo = yield* ProjectSourceRepository;
        yield* repo.insert(source({ alias: "docs" }));
        const taken = yield* Effect.flip(
          repo.insert(source({ id: "s2", externalId: "chan-2", alias: "docs" })),
        );
        const elsewhere = yield* repo.insert(
          source({ id: "s3", projectId: "p2", externalId: "chan-3", alias: "docs" }),
        );
        return { taken, elsewhere };
      }),
    );
    expect(taken).toMatchObject({ _tag: "SourceAliasTaken", projectId: "p1", alias: "docs" });
    expect(elsewhere.alias).toBe("docs");
  });

  it("updates alias and description, refusing a taken alias or a foreign source", async () => {
    const { renamed, cleared, taken, foreign } = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* ProjectSourceRepository;
        yield* repo.insert(source({ alias: "chat" }));
        yield* repo.insert(source({ id: "s2", externalId: "chan-2", alias: "docs" }));
        const renamed = yield* repo.update("p1", "s1", {
          alias: "team",
          description: "daily chatter",
          updatedAt: T1,
        });
        const cleared = yield* repo.update("p1", "s1", { description: null, updatedAt: T2 });
        const taken = yield* Effect.flip(repo.update("p1", "s1", { alias: "docs", updatedAt: T2 }));
        const foreign = yield* Effect.flip(repo.update("p2", "s1", { updatedAt: T2 }));
        return { renamed, cleared, taken, foreign };
      }),
    );
    expect(renamed).toMatchObject({ alias: "team", description: "daily chatter", updatedAt: T1 });
    expect(cleared).toMatchObject({ alias: "team", description: null, updatedAt: T2 });
    expect(taken._tag).toBe("SourceAliasTaken");
    expect(foreign._tag).toBe("SourceNotFound");
  });

  it("removes a source, freeing its link, and refuses a foreign or unknown one", async () => {
    const { removed, foreign, again, left, relinked } = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* ProjectSourceRepository;
        yield* repo.insert(source({ alias: "chat" }));
        yield* repo.insert(source({ id: "s2", externalId: "chan-2", alias: "docs" }));
        const foreign = yield* Effect.flip(repo.remove("p2", "s1"));
        const removed = yield* repo.remove("p1", "s1");
        const again = yield* Effect.flip(repo.remove("p1", "s1"));
        const left = yield* repo.listByProject("p1");
        const relinked = yield* repo.insert(source({ id: "s3", alias: "chat" }));
        return { removed, foreign, again, left, relinked };
      }),
    );
    expect(removed).toMatchObject({ id: "s1", alias: "chat" });
    expect(foreign._tag).toBe("SourceNotFound");
    expect(again._tag).toBe("SourceNotFound");
    expect(left.map((s) => s.id)).toEqual(["s2"]);
    expect(relinked).toMatchObject({ id: "s3", externalId: "chan-1" });
  });

  it("rejects setDefaultResponse for unknown or foreign source", async () => {
    const err = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* ProjectSourceRepository;
        yield* repo.insert(source());
        return yield* Effect.flip(repo.setDefaultResponse("other-project", "s1"));
      }),
    );
    expect(err._tag).toBe("SourceNotFound");
  });
});

describe("TicketRepository", () => {
  it("lists the tickets a person asked for or wrote in, newest activity first", async () => {
    const ada = { channelType: "discord", id: "u-ada" } as const;
    const from = (id: string, channelType?: string) => ({
      sender: { id, name: id },
      ...(channelType && { channelType }),
    });
    const ids = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        // Ada asked for t1.
        yield* repo.insert(ticket({ id: "t1", requester: ada, lastActivityAt: T0 }));
        // Bob asked for t2; Ada answered in its thread.
        yield* repo.insert(
          ticket({ id: "t2", requester: { channelType: "discord", id: "u-bob" } }),
        );
        yield* repo.appendEvent(
          event({ id: "e2", ticketId: "t2", type: "created", payload: from("u-bob", "discord") }),
        );
        yield* repo.appendEvent(
          event({
            id: "e3",
            ticketId: "t2",
            type: "follow_up",
            payload: from("u-ada", "discord"),
            createdAt: T2,
          }),
        );
        // Bob's alone.
        yield* repo.insert(ticket({ id: "t3" }));
        yield* repo.appendEvent(
          event({ id: "e4", ticketId: "t3", type: "created", payload: from("u-bob", "discord") }),
        );
        // The same id on another channel is someone else.
        yield* repo.insert(ticket({ id: "t4" }));
        yield* repo.appendEvent(
          event({ id: "e5", ticketId: "t4", type: "created", payload: from("u-ada", "email") }),
        );
        // A Worker's comment naming Ada's id doesn't count.
        yield* repo.insert(ticket({ id: "t5" }));
        yield* repo.appendEvent(
          event({ id: "e6", ticketId: "t5", type: "comment", payload: from("u-ada", "discord") }),
        );
        // An event without a channelType is from Discord, like `senderOf` reads it.
        yield* repo.insert(ticket({ id: "t6" }));
        yield* repo.appendEvent(
          event({ id: "e7", ticketId: "t6", type: "created", payload: from("u-ada") }),
        );
        return (yield* repo.listInvolving(ada)).map((t) => t.id);
      }),
    );
    expect(ids).toEqual(["t2", "t6", "t1"]);
  });

  it("inserts, gets, lists by status / assigned (oldest first)", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(ticket({ id: "t2", assignedAt: T2 }));
        yield* repo.insert(ticket({ id: "t1", assignedAt: T1 }));
        yield* repo.insert(ticket({ id: "t3", status: "open", workerId: null, assignedAt: null }));
        yield* repo.insert(ticket({ id: "t4", workerId: "w2" }));
        return {
          t1: yield* repo.get("t1"),
          miss: yield* Effect.flip(repo.get("nope")),
          assigned: (yield* repo.listAssigned("w1")).map((t) => t.id),
          byStatus: (yield* repo.listByStatus(["open"])).map((t) => t.id),
          empty: yield* repo.listByStatus([]),
        };
      }),
    );
    expect(out.t1.id).toBe("t1");
    expect(out.miss._tag).toBe("TicketNotFound");
    expect(out.assigned).toEqual(["t1", "t2"]);
    expect(out.byStatus).toEqual(["t3"]);
    expect(out.empty).toEqual([]);
  });

  it("claims assigned -> in_progress for the assigned worker", async () => {
    const claimed = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(ticket());
        return yield* repo.claim("t1", "w1", T1);
      }),
    );
    expect(claimed).toMatchObject({
      status: "in_progress",
      startedAt: T1,
      lastActivityAt: T1,
      workerId: "w1",
    });
  });

  it("rejects claims by the wrong worker, on non-assigned tickets, and unknown tickets", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(ticket());
        yield* repo.insert(ticket({ id: "t2", status: "open", workerId: null }));
        return {
          wrong: yield* Effect.flip(repo.claim("t1", "w2", T1)),
          open: yield* Effect.flip(repo.claim("t2", "w1", T1)),
          miss: yield* Effect.flip(repo.claim("nope", "w1", T1)),
        };
      }),
    );
    expect(out.wrong).toMatchObject({
      _tag: "ClaimConflict",
      status: "assigned",
      assignedTo: "w1",
    });
    expect(out.open).toMatchObject({ _tag: "ClaimConflict", status: "open" });
    expect(out.miss._tag).toBe("TicketNotFound");
  });

  it("round-trips the requester", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(ticket({ id: "t1", requester: { channelType: "discord", id: "u1" } }));
        yield* repo.insert(ticket({ id: "t2" }));
        return [(yield* repo.get("t1")).requester, (yield* repo.get("t2")).requester];
      }),
    );
    expect(out).toEqual([{ channelType: "discord", id: "u1" }, null]);
  });

  it("releases an assigned ticket back to open for its worker, keeping createdAt", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(ticket());
        const released = yield* repo.release("t1", "w1", T1);
        return { released, stored: yield* repo.get("t1") };
      }),
    );
    for (const t of [out.released, out.stored]) {
      expect(t).toMatchObject({
        status: "open",
        workerType: null,
        workerId: null,
        assignedAt: null,
        createdAt: T0,
        lastActivityAt: T1,
      });
    }
  });

  it("refuses to release a claimed ticket, another worker's, or an unknown one", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(ticket());
        yield* repo.insert(ticket({ id: "t2" }));
        yield* repo.claim("t2", "w1", T1);
        return {
          wrong: yield* Effect.flip(repo.release("t1", "w2", T1)),
          claimed: yield* Effect.flip(repo.release("t2", "w1", T1)),
          miss: yield* Effect.flip(repo.release("nope", "w1", T1)),
          stillAssigned: (yield* repo.get("t1")).status,
          stillRunning: (yield* repo.get("t2")).status,
        };
      }),
    );
    expect(out.wrong).toMatchObject({ _tag: "InvalidTransition", from: "assigned", to: "open" });
    expect(out.claimed).toMatchObject({ _tag: "InvalidTransition", from: "in_progress" });
    expect(out.miss._tag).toBe("TicketNotFound");
    expect([out.stillAssigned, out.stillRunning]).toEqual(["assigned", "in_progress"]);
  });

  it("reopens a completed, failed or blocked ticket to open, clearing its last run", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(
          ticket({ status: "completed", result: "done", startedAt: T0, completedAt: T0 }),
        );
        yield* repo.insert(ticket({ id: "t2", status: "failed", error: "boom", completedAt: T0 }));
        yield* repo.insert(ticket({ id: "t3", status: "cancelled", completedAt: T0 }));
        yield* repo.insert(
          ticket({
            id: "t4",
            status: "blocked",
            workerType: "local",
            workerId: "w1",
            startedAt: T0,
          }),
        );
        return {
          stale: yield* Effect.flip(repo.reopen("t1", T1, "stopped")),
          completed: yield* repo.reopen("t1", T1),
          failed: yield* repo.reopen("t2", T1),
          blocked: yield* repo.reopen("t4", T1),
          stored: yield* repo.get("t1"),
          cancelled: yield* Effect.flip(repo.reopen("t3", T1)),
          running: yield* Effect.flip(repo.reopen("t1", T1)),
        };
      }),
    );
    for (const t of [out.completed, out.failed, out.blocked, out.stored]) {
      expect(t).toMatchObject({
        status: "open",
        workerType: null,
        workerId: null,
        result: null,
        error: null,
        assignedAt: null,
        startedAt: null,
        completedAt: null,
        createdAt: T0,
        lastActivityAt: T1,
      });
    }
    expect(out.stale).toMatchObject({ _tag: "InvalidTransition", from: "completed" });
    expect(out.cancelled).toMatchObject({ _tag: "InvalidTransition", from: "cancelled" });
    expect(out.running).toMatchObject({ _tag: "InvalidTransition", from: "open" });
  });

  it("double claim: exactly one of two concurrent claims wins", async () => {
    const db = makeDb();
    await run(
      Effect.gen(function* () {
        yield* seeded;
        yield* (yield* TicketRepository).insert(ticket());
      }),
      db,
    );
    const results = await run(
      Effect.gen(function* () {
        const repo = yield* TicketRepository;
        return yield* Effect.all(
          Array.from({ length: 8 }, () => Effect.exit(repo.claim("t1", "w1", T1))),
          { concurrency: "unbounded" },
        );
      }),
      db,
    );
    expect(results.filter(Exit.isSuccess)).toHaveLength(1);
    expect(results.filter(Exit.isFailure)).toHaveLength(7);
  });

  it("double release: exactly one of two concurrent releases wins", async () => {
    const db = makeDb();
    await run(
      Effect.gen(function* () {
        yield* seeded;
        yield* (yield* TicketRepository).insert(ticket());
      }),
      db,
    );
    const results = await run(
      Effect.gen(function* () {
        const repo = yield* TicketRepository;
        return yield* Effect.all(
          Array.from({ length: 4 }, () => Effect.exit(repo.release("t1", "w1", T1))),
          { concurrency: "unbounded" },
        );
      }),
      db,
    );
    expect(results.filter(Exit.isSuccess)).toHaveLength(1);
    expect(results.filter(Exit.isFailure)).toHaveLength(3);
  });

  it("double reopen: exactly one of two concurrent reopens wins", async () => {
    const db = makeDb();
    await run(
      Effect.gen(function* () {
        yield* seeded;
        yield* (yield* TicketRepository).insert(ticket({ status: "completed", completedAt: T0 }));
      }),
      db,
    );
    const results = await run(
      Effect.gen(function* () {
        const repo = yield* TicketRepository;
        return yield* Effect.all(
          Array.from({ length: 4 }, () => Effect.exit(repo.reopen("t1", T1))),
          { concurrency: "unbounded" },
        );
      }),
      db,
    );
    expect(results.filter(Exit.isSuccess)).toHaveLength(1);
    expect(results.filter(Exit.isFailure)).toHaveLength(3);
  });

  it("reassigns an in-progress or open ticket to another worker, back to assigned", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(ticket({ status: "in_progress", startedAt: T0 }));
        yield* repo.insert(
          ticket({ id: "t2", status: "open", workerType: null, workerId: null, assignedAt: null }),
        );
        const to = { workerType: "local", workerId: "w2" } as const;
        yield* repo.reassign("t1", to, T1);
        yield* repo.reassign("t2", to, T1);
        return [yield* repo.get("t1"), yield* repo.get("t2")];
      }),
    );
    for (const t of out) {
      expect(t).toMatchObject({
        status: "assigned",
        workerId: "w2",
        assignedAt: T1,
        startedAt: null,
        createdAt: T0,
        lastActivityAt: T1,
      });
    }
  });

  it("refuses to reassign a finished ticket, to the same worker, or an unknown one", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(ticket({ status: "completed", completedAt: T0 }));
        yield* repo.insert(ticket({ id: "t2", status: "in_progress" }));
        return {
          done: yield* Effect.flip(
            repo.reassign("t1", { workerType: "local", workerId: "w2" }, T1),
          ),
          same: yield* Effect.flip(
            repo.reassign("t2", { workerType: "local", workerId: "w1" }, T1),
          ),
          miss: yield* Effect.flip(
            repo.reassign("nope", { workerType: "local", workerId: "w2" }, T1),
          ),
        };
      }),
    );
    expect(out.done).toMatchObject({ _tag: "InvalidTransition", from: "completed" });
    expect(out.same).toMatchObject({ _tag: "InvalidTransition", from: "in_progress" });
    expect(out.miss._tag).toBe("TicketNotFound");
  });

  it("reassign racing reassigns: exactly one wins", async () => {
    const db = makeDb();
    await run(
      Effect.gen(function* () {
        yield* seeded;
        yield* (yield* TicketRepository).insert(ticket({ status: "in_progress" }));
      }),
      db,
    );
    const results = await run(
      Effect.gen(function* () {
        const repo = yield* TicketRepository;
        return yield* Effect.forEach(
          ["w2", "w3", "w4"],
          (workerId) => Effect.exit(repo.reassign("t1", { workerType: "local", workerId }, T1)),
          { concurrency: "unbounded" },
        );
      }),
      db,
    );
    expect(results.filter(Exit.isSuccess)).toHaveLength(1);
    expect(results.filter(Exit.isFailure)).toHaveLength(2);
  });

  it("updates status through the state machine and stamps timestamps", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(ticket({ status: "in_progress", startedAt: T0 }));
        const done = yield* repo.updateStatus("t1", "completed", T2, { result: { ok: true } });
        const bad = yield* Effect.flip(repo.updateStatus("t1", "open", T2));
        const miss = yield* Effect.flip(repo.updateStatus("nope", "failed", T2));
        return { done, bad, miss };
      }),
    );
    expect(out.done).toMatchObject({
      status: "completed",
      completedAt: T2,
      lastActivityAt: T2,
      result: { ok: true },
    });
    expect(out.bad).toMatchObject({ _tag: "InvalidTransition", from: "completed", to: "open" });
    expect(out.miss._tag).toBe("TicketNotFound");
  });

  it("assigns open tickets (worker-specific or any-of-type); concurrent double assign yields one winner", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(
          ticket({ id: "t1", status: "open", workerId: null, workerType: null, assignedAt: null }),
        );
        yield* repo.insert(
          ticket({ id: "t2", status: "open", workerId: null, workerType: null, assignedAt: null }),
        );
        const any = yield* repo.assign("t1", { workerType: "local", workerId: null }, T1);
        const exits = yield* Effect.all(
          [
            Effect.exit(repo.assign("t2", { workerType: "local", workerId: "w1" }, T1)),
            Effect.exit(repo.assign("t2", { workerType: "local", workerId: "w2" }, T2)),
          ],
          { concurrency: "unbounded" },
        );
        return {
          any,
          exits,
          t2: yield* repo.get("t2"),
          again: yield* Effect.flip(repo.assign("t1", { workerType: "local", workerId: "w9" }, T2)),
          miss: yield* Effect.flip(
            repo.assign("nope", { workerType: "local", workerId: null }, T2),
          ),
        };
      }),
    );
    expect(out.any).toMatchObject({
      status: "assigned",
      assignedAt: T1,
      workerType: "local",
      workerId: null,
    });
    expect(out.exits.filter(Exit.isSuccess)).toHaveLength(1);
    expect(out.t2.status).toBe("assigned");
    expect(out.again._tag).toBe("InvalidTransition");
    expect(out.miss._tag).toBe("TicketNotFound");
  });

  it("a concurrent status change is never overwritten: the loser re-validates", async () => {
    const { exits, final } = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(ticket({ status: "in_progress", startedAt: T0 }));
        const exits = yield* Effect.all(
          [
            Effect.exit(repo.updateStatus("t1", "blocked", T1)),
            Effect.exit(repo.updateStatus("t1", "completed", T2)),
          ],
          { concurrency: "unbounded" },
        );
        return { exits, final: yield* repo.get("t1") };
      }),
    );
    // Both read in_progress; one write wins, the other re-reads and hits the state machine
    // (blocked -> completed is illegal; completed is terminal).
    expect(exits.filter(Exit.isSuccess).length).toBeGreaterThanOrEqual(1);
    expect(["blocked", "completed"]).toContain(final.status);
  });

  it("appends events, bumps last_activity_at, lists chronologically with limit", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        yield* repo.insert(ticket());
        yield* repo.appendEvent(event({ id: "e1", createdAt: T1 }));
        yield* repo.appendEvent(event({ id: "e2", createdAt: T2, body: "second" }));
        return {
          t: yield* repo.get("t1"),
          all: (yield* repo.listEvents("t1")).map((e) => e.id),
          last: yield* repo.listEvents("t1", 1),
          missAppend: yield* Effect.flip(repo.appendEvent(event({ id: "e3", ticketId: "nope" }))),
          missList: yield* Effect.flip(repo.listEvents("nope")),
        };
      }),
    );
    expect(out.t.lastActivityAt).toBe(T2);
    expect(out.all).toEqual(["e1", "e2"]);
    expect(out.last).toEqual([event({ id: "e2", createdAt: T2, body: "second" })]);
    expect(out.missAppend._tag).toBe("TicketNotFound");
    expect(out.missList._tag).toBe("TicketNotFound");
  });

  it("lists by project, by worker (newest first) and updated since, in status order", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        yield* (yield* ProjectRepository).insert(project({ id: "p2" }));
        const repo = yield* TicketRepository;
        yield* repo.insert(ticket({ id: "a", status: "completed", createdAt: T0 }));
        yield* repo.insert(ticket({ id: "b", status: "assigned", createdAt: T2, updatedAt: T2 }));
        yield* repo.insert(ticket({ id: "c", status: "open", workerId: null, createdAt: T1 }));
        yield* repo.insert(ticket({ id: "d", projectId: "p2", workerId: "w2", createdAt: T1 }));
        yield* repo.insert(ticket({ id: "e", status: "assigned", workerId: null, createdAt: T1 }));
        const ids = (list: ReadonlyArray<Ticket>) => list.map((t) => t.id);
        return {
          project: ids(yield* repo.listByProject("p1")),
          worker: ids(yield* repo.listByWorker("w1", 10)),
          workerLimited: ids(yield* repo.listByWorker("w1", 1)),
          updated: ids(yield* repo.listUpdatedSince(T1, [])),
          updatedOrOpen: ids(yield* repo.listUpdatedSince(T1, ["open"])),
        };
      }),
    );
    expect(out.project).toEqual(["e", "b", "a", "c"]);
    expect(out.worker).toEqual(["b", "a"]);
    expect(out.workerLimited).toEqual(["b"]);
    expect(out.updated).toEqual(["b"]);
    expect(out.updatedOrOpen).toEqual(["b", "c"]);
  });

  it("lists one type of event across more tickets than D1 binds in one statement", async () => {
    const ids = Array.from({ length: 200 }, (_, i) => `t${i}`);
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* TicketRepository;
        for (const id of ids) {
          yield* repo.insert(ticket({ id }));
          yield* repo.appendEvent(event({ id: `${id}-c`, ticketId: id, type: "created" }));
          yield* repo.appendEvent(event({ id: `${id}-x`, ticketId: id, createdAt: T0 }));
        }
        yield* repo.appendEvent(
          event({ id: "t7-c2", ticketId: "t7", type: "created", createdAt: T2 }),
        );
        return (yield* repo.listEventsOfType([...ids, "nope"], "created")).map((e) => e.id);
      }),
    );
    expect(out).toHaveLength(201);
    expect(new Set(out)).toEqual(new Set([...ids.map((id) => `${id}-c`), "t7-c2"]));
    expect(out.indexOf("t7-c")).toBeLessThan(out.indexOf("t7-c2"));
  });

  it("dashboard reads search an index instead of scanning the table", async () => {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const sqlite = new Database(":memory:");
    const db = drizzle({
      client: sqlite,
      logger: { logQuery: (sql, params) => void statements.push({ sql, params }) },
    });
    migrate(db, { migrationsFolder: new URL("../../migrations", import.meta.url).pathname });
    statements.length = 0;
    await run(
      Effect.gen(function* () {
        const repo = yield* TicketRepository;
        yield* repo.listUpdatedSince(T0, ["open", "assigned"]);
        yield* repo.listUpdatedSince(T0, []);
        yield* repo.listByProject("p1");
        yield* repo.listByWorker("w1", 50);
        yield* repo.listEventsSince(T0, 200);
        yield* repo.listEventsOfType(["t1"], "created");
      }),
      db as unknown as ReturnType<typeof makeDb>,
    );
    const plans = statements.map(({ sql, params }) =>
      (
        sqlite.query(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as never[])) as Array<{
          detail: string;
        }>
      )
        .map((row) => row.detail)
        .join(" | "),
    );
    expect(plans).toHaveLength(6);
    for (const plan of plans) expect(plan).not.toMatch(/\bSCAN\b/);
  });
});

describe("MemoryRepository", () => {
  it("lists newest first, filters by type, limits, and searches case-insensitively", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* MemoryRepository;
        yield* repo.insert(memory({ id: "m1", title: "Alpha", content: "100% done_" }));
        yield* repo.insert(memory({ id: "m2", type: "manual", title: "Beta", createdAt: T1 }));
        yield* repo.insert(
          memory({ id: "m3", title: "Gamma", content: "alpha again", createdAt: T2 }),
        );
        return {
          list: (yield* repo.list("p1")).map((e) => e.id),
          typed: (yield* repo.list("p1", { type: "manual" })).map((e) => e.id),
          limited: (yield* repo.list("p1", { limit: 1 })).map((e) => e.id),
          search: (yield* repo.search("p1", "ALPHA")).map((e) => e.id),
          wildcard: (yield* repo.search("p1", "%")).map((e) => e.id),
          searchLimited: (yield* repo.search("p1", "alpha", 1)).map((e) => e.id),
          otherProject: yield* repo.search("p9", "alpha"),
          first: (yield* repo.list("p1"))[2],
        };
      }),
    );
    expect(out.list).toEqual(["m3", "m2", "m1"]);
    expect(out.typed).toEqual(["m2"]);
    expect(out.limited).toEqual(["m3"]);
    expect(out.search).toEqual(["m3", "m1"]);
    expect(out.wildcard).toEqual(["m1"]);
    expect(out.searchLimited).toEqual(["m3"]);
    expect(out.otherProject).toEqual([]);
    expect(out.first?.sourceMetadata).toEqual({ k: "v" });
  });
});

const chat = (over: Partial<ChannelMessage> = {}): ChannelMessage => ({
  id: "c1",
  projectId: "p1",
  channelType: "discord",
  channelId: "chan",
  threadId: null,
  externalId: "x1",
  senderId: "u1",
  senderName: "Ada",
  content: "hi",
  url: null,
  sentAt: T0,
  ...over,
});

describe("ChannelMessageRepository", () => {
  it("stores each message once, lists oldest first, reports pending, and removes", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* ChannelMessageRepository;
        const first = yield* repo.append(chat({ id: "c2", externalId: "x2", sentAt: T1 }));
        const again = yield* repo.append(chat({ id: "c9", externalId: "x2", sentAt: T1 }));
        yield* repo.append(chat({ id: "c1", externalId: "x1", sentAt: T0, threadId: "th" }));
        yield* repo.append(chat({ id: "c3", externalId: "x3", sentAt: T2 }));
        const pending = yield* repo.pending;
        const listed = (yield* repo.list("p1", 2)).map((m) => [m.id, m.threadId]);
        yield* repo.remove(["c1", "c2"]);
        const afterRemove = (yield* repo.list("p1", 10)).map((m) => m.id);
        yield* repo.append(chat({ id: "c4", externalId: "x4", sentAt: T0 }));
        const dropped = yield* repo.removeSentBefore(T1);
        return {
          first,
          again,
          pending,
          listed,
          afterRemove,
          dropped,
          left: (yield* repo.list("p1", 10)).map((m) => m.id),
        };
      }),
    );
    expect(out.first).toBe(true);
    expect(out.again).toBe(false);
    expect(out.pending).toEqual([{ projectId: "p1", count: 3, oldestAt: T0, newestAt: T2 }]);
    expect(out.listed).toEqual([
      ["c1", "th"],
      ["c2", null],
    ]);
    expect(out.afterRemove).toEqual(["c3"]);
    expect(out.dropped).toBe(1);
    expect(out.left).toEqual(["c3"]);
  });
});

describe("AuditLogRepository", () => {
  const entry = (id: string, at: string, over: Partial<AuditEntry> = {}): AuditEntry => ({
    id,
    at,
    kind: "worker",
    action: "registered",
    actorType: "person",
    actorId: "u1",
    actorName: "Ada",
    projectId: null,
    ticketId: null,
    workerId: "w1",
    summary: id,
    payload: { n: id },
    ...over,
  });

  it("appends, dedupes by key, and lists newest-logged first with filters and paging", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const repo = yield* AuditLogRepository;
        yield* repo.append(entry("a", T1), "k1");
        yield* repo.append(entry("b", T0, { projectId: "p1", kind: "ticket", payload: null }));
        yield* repo.append(entry("c", T2, { projectId: "p1", workerId: "w2" }));
        const again = yield* repo.append(entry("z", T2), "k1");
        const page1 = yield* repo.list({ limit: 2 });
        const page2 = yield* repo.list({ limit: 2, before: page1.next! });
        return {
          again,
          page1,
          page2,
          project: yield* repo.list({ projectId: "p1", limit: 10 }),
          tickets: yield* repo.list({ projectId: "p1", kind: "ticket", limit: 10 }),
          worker: yield* repo.list({ workerId: "w2", limit: 10 }),
          pruned: yield* repo.removeBefore(T1),
          left: yield* repo.list({ limit: 10 }),
        };
      }),
    );
    expect(out.again).toBe(false);
    expect(out.page1.entries.map((e) => e.id)).toEqual(["c", "b"]);
    expect(out.page1.next).toBe(2);
    expect(out.worker.entries.map((e) => e.id)).toEqual(["c"]);
    expect(out.page2).toEqual({ entries: [entry("a", T1)], next: null });
    expect(out.project.entries.map((e) => e.id)).toEqual(["c", "b"]);
    expect(out.tickets.entries).toEqual([
      entry("b", T0, { projectId: "p1", kind: "ticket", payload: null }),
    ]);
    expect(out.pruned).toBe(1);
    expect(out.left.entries.map((e) => e.id)).toEqual(["c", "a"]);
  });

  it("migrates every inbound log row into the audit log", async () => {
    // Apply the migrations before the audit log's, write inbound_log rows, then apply the rest.
    const source = new URL("../../migrations", import.meta.url).pathname;
    const folders = readdirSync(source).sort();
    const auditLog = folders.findIndex((f) => f.endsWith("_audit_log_replaces_inbound_log"));
    const earlier = mkdtempSync(join(tmpdir(), "audit-migration-"));
    for (const f of folders.slice(0, auditLog))
      cpSync(join(source, f), join(earlier, f), { recursive: true });
    const sqlite = new Database(":memory:");
    const db = drizzle({ client: sqlite });
    migrate(db, { migrationsFolder: earlier });
    rmSync(earlier, { recursive: true });
    db.insert(schema.orgs).values({ id: "o1", name: "Org", createdAt: T0 }).run();
    sqlite.run(
      `INSERT INTO projects (id, org_id, name, custom_instructions, status, created_at, updated_at, channel_digest, channel_digest_notify)
       VALUES ('p1', 'o1', 'Proj', '', 'active', '${T0}', '${T0}', 1, 0)`,
    );
    const row = (id: string, at: string, content: string, attachments: number, mentions: number) =>
      sqlite.run(
        `INSERT INTO inbound_log (id, project_id, channel_type, channel_id, thread_id, external_id, sender_id, sender_name, content, mentions_bot, attachment_count, url, received_at)
         VALUES ('${id}', 'p1', 'discord', 'chan', NULL, 'x-${id}', 'u1', 'Ada', '${content}', ${mentions}, ${attachments}, 'https://d/${id}', '${at}')`,
      );
    row("late", T2, "hi", 0, 1);
    row("early", T0, "", 2, 0);
    row("long", T1, "y".repeat(150), 0, 0);
    migrate(db, { migrationsFolder: source });
    const { entries } = await Effect.runPromise(
      Effect.flatMap(AuditLogRepository, (r) => r.list({ limit: 10 })).pipe(
        Effect.provide(reposOf(db)),
      ),
    );
    expect(
      entries.map((e) => [e.id, e.summary.length > 20 ? e.summary.length : e.summary]),
    ).toEqual([
      ["late", "hi"],
      ["long", 140],
      ["early", "2 attachment(s)"],
    ]);
    expect(entries[0]).toEqual({
      id: "late",
      at: T2,
      kind: "inbound_event",
      action: "received",
      actorType: "person",
      actorId: "u1",
      actorName: "Ada",
      projectId: "p1",
      ticketId: null,
      workerId: null,
      summary: "hi",
      payload: {
        channelType: "discord",
        channelId: "chan",
        threadId: null,
        externalId: "x-late",
        content: "hi",
        mentionsBot: true,
        attachmentCount: 0,
        url: "https://d/late",
      },
    });
    const tables = sqlite.query("SELECT name FROM sqlite_master WHERE name = 'inbound_log'").all();
    expect(tables).toEqual([]);
  });
});

describe("WorkerRepository", () => {
  it("registers on first heartbeat, then updates last_seen_at and current ticket", async () => {
    const out = await run(
      Effect.gen(function* () {
        const repo = yield* WorkerRepository;
        const first = yield* repo.heartbeat({
          workerId: "w1",
          workerType: "local",
          ticketId: null,
          at: T0,
        });
        const second = yield* repo.heartbeat({
          workerId: "w1",
          workerType: "local",
          ticketId: "t1",
          at: T1,
        });
        return {
          first,
          second,
          got: yield* repo.get("w1"),
          list: yield* repo.list,
          miss: yield* Effect.flip(repo.get("nope")),
        };
      }),
    );
    expect(out.first).toEqual({
      id: "w1",
      workerType: "local",
      ownerChannelType: null,
      ownerId: null,
      registered: false,
      name: null,
      currentTicketId: null,
      lastSeenAt: T0,
      createdAt: T0,
    });
    expect(out.second).toMatchObject({ currentTicketId: "t1", lastSeenAt: T1, createdAt: T0 });
    expect(out.got).toEqual(out.second);
    expect(out.list).toHaveLength(1);
    expect(out.miss._tag).toBe("WorkerNotFound");
  });

  it("registers personal workers by owner and finds them by secret hash, never exposing it", async () => {
    const out = await run(
      Effect.gen(function* () {
        const repo = yield* WorkerRepository;
        const owner = { channelType: "discord" as const, id: "u1" };
        const mine = yield* repo.register({
          id: "local-a",
          workerType: "local",
          owner,
          name: "laptop",
          secretHash: "h1",
          at: T0,
        });
        yield* repo.register({
          id: "local-b",
          workerType: "local",
          owner: { channelType: "discord", id: "u2" },
          name: "desktop",
          secretHash: "h2",
          at: T0,
        });
        // A heartbeat keeps the owner.
        const beat = yield* repo.heartbeat({
          workerId: "local-a",
          workerType: "local",
          ticketId: null,
          at: T1,
        });
        return {
          mine,
          beat,
          byHash: yield* repo.findBySecretHash("h1"),
          noHash: yield* repo.findBySecretHash("nope"),
          owned: (yield* repo.listByOwner("discord", "u1")).map((w) => w.id),
          removed: yield* repo.remove("local-a"),
          removedAgain: yield* repo.remove("local-a"),
          afterRemove: yield* repo.findBySecretHash("h1"),
        };
      }),
    );
    expect(out.mine).toMatchObject({ ownerChannelType: "discord", ownerId: "u1", name: "laptop" });
    expect(out.mine).not.toHaveProperty("secretHash");
    expect(out.beat).toMatchObject({ ownerId: "u1", lastSeenAt: T1 });
    expect(out.byHash?.id).toBe("local-a");
    expect(out.byHash).not.toHaveProperty("secretHash");
    expect(out.noHash).toBeUndefined();
    expect(out.owned).toEqual(["local-a"]);
    expect(out.removed).toBe(true);
    expect(out.removedAgain).toBe(false);
    expect(out.afterRemove).toBeUndefined();
  });

  it("registers a shared device with no owner, still behind its secret", async () => {
    const out = await run(
      Effect.gen(function* () {
        const repo = yield* WorkerRepository;
        const shared = yield* repo.register({
          id: "shared-a",
          workerType: "local",
          owner: null,
          name: "build-box",
          secretHash: "hs",
          at: T0,
        });
        return { shared, byHash: yield* repo.findBySecretHash("hs") };
      }),
    );
    expect(out.shared).toMatchObject({
      ownerChannelType: null,
      ownerId: null,
      registered: true,
      name: "build-box",
    });
    expect(out.byHash?.id).toBe("shared-a");
  });
});

describe("SkillRepository", () => {
  const set = (over: Partial<{ id: string; name: string }> = {}) => ({
    id: "set1",
    name: "dev",
    description: "code",
    instructions: "",
    createdAt: T0,
    updatedAt: T0,
    ...over,
  });
  const skill = (over: Record<string, unknown> = {}) => ({
    id: "k1",
    taskTypeId: "set1",
    source: "acme/skills",
    slug: "tdd",
    name: "tdd",
    description: "d",
    path: "skills/tdd",
    sha: "tree-1",
    archiveKey: "skills/set1/k1/tree-1.zip",
    fileCount: 1,
    bytes: 5,
    fetchedAt: T0,
    fetchedBy: null,
    ...over,
  });

  it("stores sets with unique names, and lists, renames and deletes them", async () => {
    const out = await run(
      Effect.gen(function* () {
        const repo = yield* SkillRepository;
        yield* repo.insertSet(set());
        yield* repo.insertSet(set({ id: "set2", name: "writing" }));
        const dup = yield* repo.insertSet(set({ id: "set3" })).pipe(Effect.flip);
        const renamed = yield* repo.updateSet("set1", { name: "development", updatedAt: T1 });
        const sameName = yield* repo.updateSet("set1", { name: "development", updatedAt: T1 });
        const clash = yield* repo
          .updateSet("set1", { name: "writing", updatedAt: T1 })
          .pipe(Effect.flip);
        const noRename = yield* repo.updateSet("set1", { description: "x", updatedAt: T2 });
        const missing = yield* repo.updateSet("nope", { updatedAt: T1 }).pipe(Effect.flip);
        const got = yield* repo.getSet("set1");
        const missingGet = yield* repo.getSet("nope").pipe(Effect.flip);
        const names = (yield* repo.listSets).map((s) => s.name).sort();
        yield* repo.deleteSet("set2");
        const missingDelete = yield* repo.deleteSet("set2").pipe(Effect.flip);
        return {
          dup,
          renamed,
          sameName,
          clash,
          noRename,
          missing,
          got,
          missingGet,
          names,
          missingDelete,
        };
      }),
    );
    expect(out.dup._tag).toBe("TaskTypeNameTaken");
    expect(out.renamed.name).toBe("development");
    expect(out.sameName.name).toBe("development");
    expect(out.clash._tag).toBe("TaskTypeNameTaken");
    expect(out.noRename).toMatchObject({ name: "development", description: "x", updatedAt: T2 });
    expect(out.missing._tag).toBe("TaskTypeNotFound");
    expect(out.got.id).toBe("set1");
    expect(out.missingGet._tag).toBe("TaskTypeNotFound");
    expect(out.names).toEqual(["development", "writing"]);
    expect(out.missingDelete._tag).toBe("TaskTypeNotFound");
  });

  it("pins skills with where their zip is kept; an upsert on the same source and slug keeps the id", async () => {
    const out = await run(
      Effect.gen(function* () {
        const repo = yield* SkillRepository;
        yield* repo.insertSet(set());
        const first = yield* repo.upsertSkill(skill());
        const again = yield* repo.upsertSkill(
          skill({
            id: "k-new",
            sha: "tree-2",
            fetchedBy: "Olga",
            archiveKey: "skills/set1/k1/tree-2.zip",
          }),
        );
        yield* repo.upsertSkill(skill({ id: "k2", slug: "review", name: "review" }));
        const listed = yield* repo.listSkills("set1");
        const got = yield* repo.getSkill("k1");
        const missing = yield* repo.getSkill("nope").pipe(Effect.flip);
        yield* repo.removeSkill("k2");
        const missingRemove = yield* repo.removeSkill("k2").pipe(Effect.flip);
        return { first, again, listed, got, missing, missingRemove };
      }),
    );
    // Lists carry no file contents.
    expect(out.first).not.toHaveProperty("files");
    expect(out.again.id).toBe("k1");
    expect(out.again).toMatchObject({ sha: "tree-2", fetchedBy: "Olga" });
    expect(out.listed.map((s) => s.slug)).toEqual(["review", "tdd"]);
    expect(out.got.sha).toBe("tree-2");
    expect(out.missing._tag).toBe("SkillNotFound");
    // Only where the zip is kept is stored; the files are in the asset store.
    expect(out.got.archiveKey).toBe("skills/set1/k1/tree-2.zip");
    expect(out).not.toHaveProperty("bundle");
    expect(out.missingRemove._tag).toBe("SkillNotFound");
  });

  it("deleting a set removes its skills, and a ticket keeps its task type id", async () => {
    const out = await run(
      Effect.gen(function* () {
        const repo = yield* SkillRepository;
        yield* repo.insertSet(set());
        yield* repo.upsertSkill(skill());
        yield* repo.deleteSet("set1");
        const left = yield* repo.listSkills("set1");
        yield* (yield* ProjectRepository).insert(project());
        const t = yield* (yield* TicketRepository).insert({
          ...ticket(),
          taskTypeId: "set1",
        } as Ticket);
        return { left, t };
      }),
    );
    expect(out.left).toEqual([]);
    expect(out.t.taskTypeId).toBe("set1");
  });
});

describe("RunRepository", () => {
  const mkRun = (id: string, startedAt: string, over: Partial<Run> = {}): Run => ({
    id,
    ticketId: "t1",
    workerId: "w1",
    agent: "claude",
    model: null,
    status: "running",
    exitCode: null,
    startedAt,
    endedAt: null,
    eventCount: 0,
    errorCount: 0,
    bytes: 0,
    nextSeq: 0,
    truncated: false,
    expired: false,
    ...over,
  });

  it("saves and updates a run, lists a ticket's oldest first, and finds the stored old ones", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        yield* (yield* TicketRepository).insert(ticket());
        const repo = yield* RunRepository;
        yield* repo.save(mkRun("r2", T1));
        yield* repo.save(mkRun("r1", T0));
        yield* repo.save(mkRun("r1", T0, { status: "succeeded", exitCode: 0, eventCount: 4 }));
        yield* repo.save(mkRun("old", "2026-11-03T00:00:00.000Z", { expired: true }));
        return {
          one: yield* repo.get("r1"),
          missing: yield* repo.get("nope"),
          listed: (yield* repo.listByTicket("t1")).map((r) => r.id),
          stored: (yield* repo.listStoredBefore(T1)).map((r) => r.id),
        };
      }),
    );
    expect(out.one).toMatchObject({ status: "succeeded", exitCode: 0, eventCount: 4 });
    expect(out.missing).toBeUndefined();
    expect(out.listed).toEqual(["old", "r1", "r2"]);
    expect(out.stored).toEqual(["r1"]);
  });
});

const mailItem = (over: Partial<EmailItem> = {}): EmailItem => ({
  id: "e1",
  owner: { channelType: "discord", id: "u1" },
  messageId: "g1",
  threadId: "t1",
  fromName: "Dana",
  fromAddress: "dana@acme.test",
  subject: "Hello",
  body: "text",
  receivedAt: T0,
  status: "unassigned",
  projectId: null,
  assignedBy: null,
  suggestedProjectId: null,
  confidence: null,
  ...over,
});

describe("EmailRepository", () => {
  const ada = { channelType: "discord", id: "u1" } as const;
  const bob = { channelType: "discord", id: "u2" } as const;

  it("keeps a mailbox per person and lists only the switched-on ones", async () => {
    const out = await run(
      Effect.gen(function* () {
        const repo = yield* EmailRepository;
        const none = yield* repo.mailbox(ada);
        const base = {
          createTasks: false,
          label: null,
          cursor: null,
          lastSyncAt: null,
          needsReconnect: false,
        };
        yield* repo.saveMailbox({ owner: ada, enabled: true, ...base });
        yield* repo.saveMailbox({ owner: bob, enabled: false, ...base });
        yield* repo.saveMailbox({
          owner: ada,
          enabled: true,
          createTasks: true,
          label: "Label_1",
          cursor: "h9",
          lastSyncAt: T1,
          needsReconnect: true,
        });
        return {
          none,
          ada: yield* repo.mailbox(ada),
          enabled: (yield* repo.enabledMailboxes).map((m) => m.owner.id),
        };
      }),
    );
    expect(out.none).toBeNull();
    expect(out.ada).toEqual({
      owner: ada,
      enabled: true,
      createTasks: true,
      label: "Label_1",
      cursor: "h9",
      lastSyncAt: T1,
      needsReconnect: true,
    });
    expect(out.enabled).toEqual(["u1"]);
  });

  it("stores each message once per owner, lists waiting mail newest first, and updates", async () => {
    const out = await run(
      Effect.gen(function* () {
        const repo = yield* EmailRepository;
        const first = yield* repo.insert(mailItem());
        const again = yield* repo.insert(mailItem({ id: "e9" }));
        yield* repo.insert(mailItem({ id: "e2", messageId: "g2", receivedAt: T2 }));
        yield* repo.insert(mailItem({ id: "e3", messageId: "g1", owner: bob }));
        yield* repo.update("e1", { suggestedProjectId: "p1", confidence: 0.5 });
        const waiting = (yield* repo.listUnassigned(ada)).map((e) => e.id);
        yield* repo.update("e2", {
          status: "assigned",
          projectId: "p1",
          assignedBy: "person",
          body: "",
        });
        return {
          first,
          again,
          waiting,
          afterAssign: (yield* repo.listUnassigned(ada)).map((e) => e.id),
          e1: yield* repo.get("e1"),
          e2: yield* repo.get("e2"),
          missing: yield* repo.get("nope"),
        };
      }),
    );
    expect(out.first).toBe(true);
    expect(out.again).toBe(false);
    expect(out.waiting).toEqual(["e2", "e1"]);
    expect(out.afterAssign).toEqual(["e1"]);
    expect(out.e1).toMatchObject({ suggestedProjectId: "p1", confidence: 0.5, owner: ada });
    expect(out.e2).toMatchObject({ status: "assigned", body: "", assignedBy: "person" });
    expect(out.missing).toBeNull();
  });

  it("offers hand-filed emails as examples and drops old ones by status", async () => {
    const out = await run(
      Effect.gen(function* () {
        const repo = yield* EmailRepository;
        const filed = { status: "assigned", projectId: "p1" } as const;
        yield* repo.insert(mailItem({ id: "e1", messageId: "a", ...filed, assignedBy: "person" }));
        yield* repo.insert(
          mailItem({
            id: "e2",
            messageId: "b",
            ...filed,
            assignedBy: "classifier",
            receivedAt: T2,
          }),
        );
        yield* repo.insert(mailItem({ id: "e3", messageId: "c", receivedAt: T0 }));
        yield* repo.insert(
          mailItem({ id: "e4", messageId: "d", status: "dismissed", receivedAt: T0 }),
        );
        yield* repo.insert(mailItem({ id: "e5", messageId: "f", receivedAt: T2 }));
        const examples = (yield* repo.examples(10)).map((e) => e.id);
        const removed = yield* repo.removeOlder({ waitingBefore: T1, filedBefore: T0 });
        const left: string[] = [];
        for (const id of ["e1", "e2", "e3", "e4", "e5"]) {
          if (yield* repo.get(id)) left.push(id);
        }
        return { examples, removed, left };
      }),
    );
    expect(out.examples).toEqual(["e1"]);
    expect(out.removed).toBe(2);
    expect(out.left).toEqual(["e1", "e2", "e5"]);
  });
});

describe("KnowledgeBaseRepository", () => {
  const page = (over: Partial<KbPage> = {}): KbPage => ({
    id: "k1",
    projectId: "p1",
    slug: "export",
    title: "Export",
    summary: "How export works",
    body: "Runs as a job. 100% done_",
    version: 1,
    updatedBy: "llm",
    createdAt: T0,
    updatedAt: T0,
    ...over,
  });

  it("upserts pages by slug, searches, lists, links and deletes", async () => {
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const kb = yield* KnowledgeBaseRepository;
        yield* kb.putPage(page());
        yield* kb.putPage(page({ id: "k2", slug: "glossary", title: "Glossary", updatedAt: T1 }));
        yield* kb.putPage(page({ id: "ignored", body: "Rewritten.", version: 2, updatedAt: T2 }));
        yield* kb.setLinks({ id: "k1", projectId: "p1" }, ["glossary", "jobs"]);
        yield* kb.setLinks({ id: "k1", projectId: "p1" }, ["glossary"]);
        const result = {
          listed: (yield* kb.listPages("p1")).map((p) => [p.slug, p.version, p.body]),
          got: (yield* kb.getPage("p1", "export"))?.id,
          missing: yield* kb.getPage("p1", "nope"),
          search: (yield* kb.searchPages("p1", "REWRITTEN")).map((p) => p.slug),
          wildcard: (yield* kb.searchPages("p1", "%")).length,
          limited: (yield* kb.searchPages("p1", "o", 1)).length,
          back: yield* kb.backlinks("p1", "glossary"),
          noBack: yield* kb.backlinks("p1", "jobs"),
        };
        yield* kb.setLinks({ id: "k1", projectId: "p1" }, []);
        const cleared = yield* kb.backlinks("p1", "glossary");
        yield* kb.deletePage("k1");
        return { ...result, cleared, afterDelete: (yield* kb.listPages("p1")).map((p) => p.slug) };
      }),
    );
    expect(out.listed).toEqual([
      ["export", 2, "Rewritten."],
      ["glossary", 1, "Runs as a job. 100% done_"],
    ]);
    expect(out.got).toBe("k1");
    expect(out.missing).toBeNull();
    expect(out.search).toEqual(["export"]);
    expect(out.wildcard).toBe(1); // the literal "%" in one body, not a wildcard
    expect(out.limited).toBe(1);
    expect(out.back).toEqual(["export"]);
    expect(out.noBack).toEqual([]);
    expect(out.cleared).toEqual([]);
    expect(out.afterDelete).toEqual(["glossary"]);
  });

  it("stores batches with their revisions, newest first, and updates their status", async () => {
    const change = (id: string, createdAt: string, status: KbChange["status"] = "proposed") => ({
      id,
      projectId: "p1",
      actor: "llm",
      reason: `Reason ${id}`,
      sourceRef: null,
      status,
      createdAt,
      decidedBy: null,
      decidedAt: null,
    });
    const revision = (id: string, changeId: string): KbRevision => ({
      id,
      changeId,
      pageId: "k1",
      slug: "export",
      titleBefore: null,
      summaryBefore: null,
      bodyBefore: null,
      titleAfter: "Export",
      summaryAfter: "s",
      bodyAfter: "b",
      baseVersion: 0,
    });
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const kb = yield* KnowledgeBaseRepository;
        yield* kb.insertChange(change("c1", T0), [revision("r1", "c1"), revision("r2", "c1")]);
        yield* kb.insertChange(change("c2", T1, "applied"), []);
        yield* kb.setChangeStatus("c1", "accepted", "admin1", T2);
        return {
          got: yield* kb.getChange("c1"),
          none: yield* kb.getChange("nope"),
          all: (yield* kb.listChanges("p1")).map((c) => c.id),
          applied: (yield* kb.listChanges("p1", { status: "applied" })).map((c) => c.id),
          limited: (yield* kb.listChanges("p1", { limit: 1 })).map((c) => c.id),
          revisions: (yield* kb.listRevisions("c1")).map((r) => r.id),
        };
      }),
    );
    expect(out.got).toMatchObject({ status: "accepted", decidedBy: "admin1", decidedAt: T2 });
    expect(out.none).toBeNull();
    expect(out.all).toEqual(["c2", "c1"]);
    expect(out.applied).toEqual(["c2"]);
    expect(out.limited).toEqual(["c2"]);
    expect(out.revisions).toEqual(["r1", "r2"]);
  });

  it("appends to the log and lists it newest first", async () => {
    const entry = (id: string, at: string): KbLogEntry => ({
      id,
      projectId: "p1",
      at,
      kind: "ingest",
      pageSlug: null,
      changeId: null,
      summary: id,
      actor: "llm",
    });
    const out = await run(
      Effect.gen(function* () {
        yield* seeded;
        const kb = yield* KnowledgeBaseRepository;
        yield* kb.appendLog(entry("l1", T0));
        yield* kb.appendLog(entry("l2", T1));
        return {
          all: (yield* kb.listLog("p1")).map((e) => e.id),
          limited: (yield* kb.listLog("p1", 1)).map((e) => e.id),
        };
      }),
    );
    expect(out).toEqual({ all: ["l2", "l1"], limited: ["l2"] });
  });
});
