import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Clock, type Ticket, TicketRepository } from "@project-os/core";
import { DrizzleSqlite, SqliteRepositories, schema } from "@project-os/db-sqlite";
import { migrationsFolder } from "@project-os/db-sqlite/migrations-folder";
import {
  IdGeneratorSequential,
  makeChannelGatewayRecording,
  makeUserConnectionsInMemory,
} from "@project-os/testing";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { checkPullRequests } from "./pull-requests.ts";

const T0 = Date.parse("2026-11-04T00:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ADA = { channelType: "discord", id: "u-ada" } as const;
const pr = (n: number) => `https://github.com/acme/web/pull/${n}`;

/**
 * The real migrations and repositories on an in-memory SQLite, counting every query, with a fake
 * GitHub, a recording channel gateway and a clock the test moves. `folder` holds the migrations
 * to start from; `migrate` applies the rest.
 */
const makeHarness = (folder = migrationsFolder) => {
  const sqlite = new Database(":memory:");
  sqlite.run("PRAGMA foreign_keys = ON");
  const counter = { queries: 0 };
  const db = drizzle({ client: sqlite, logger: { logQuery: () => void counter.queries++ } });
  migrate(db, { migrationsFolder: folder });
  const createdAt = new Date(T0).toISOString();
  db.insert(schema.orgs).values({ id: "o1", name: "Org", createdAt }).run();
  // Raw SQL: `folder` may hold migrations older than the columns the schema now has.
  sqlite.run(
    "insert into projects (id, org_id, name, custom_instructions, status, created_at, updated_at) values ('p1', 'o1', 'P', '', 'active', ?, ?)",
    [createdAt, createdAt],
  );
  const gateway = makeChannelGatewayRecording();
  const connections = makeUserConnectionsInMemory();
  connections.link(ADA, "github", "gh-token");
  const clock = { now: T0 };
  /** PR states by URL; `polled` lists the PRs fetched, in order. `down`: every fetch rejects. */
  const github = {
    pulls: new Map<string, { merged: boolean; state: string }>(),
    polled: [] as string[],
    down: false,
  };
  const fetch = (async (input: string) => {
    const [, repo, number] = /repos\/acme\/(\w+)\/pulls\/(\d+)$/.exec(String(input))!;
    const url = `https://github.com/acme/${repo}/pull/${number}`;
    github.polled.push(url);
    if (github.down) throw new TypeError("fetch failed");
    const pull = github.pulls.get(url);
    return pull ? Response.json(pull) : new Response("not found", { status: 404 });
  }) as unknown as typeof globalThis.fetch;
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      SqliteRepositories.pipe(Layer.provide(DrizzleSqlite.from(db))),
      gateway.layer,
      connections.layer,
      IdGeneratorSequential,
      Layer.succeed(Clock, { now: Effect.sync(() => new Date(clock.now)) }),
    ),
  );
  const run = <A, E>(
    effect: Effect.Effect<A, E, ManagedRuntime.ManagedRuntime.Services<typeof runtime>>,
  ) => runtime.runPromise(effect);
  const at = () => new Date(clock.now).toISOString();

  /** The Worker reports `body` as its result and completes the ticket. */
  const finish = (id: string, body: string) =>
    run(
      Effect.gen(function* () {
        const tickets = yield* TicketRepository;
        yield* tickets.appendEvent({
          id: `${id}-result-${clock.now}`,
          ticketId: id,
          type: "result",
          actor: "worker",
          actorId: "w1",
          body,
          payload: null,
          createdAt: at(),
        });
        yield* tickets.updateStatus(id, "completed", at());
      }),
    );

  /** Ada's ticket `id`, in its own thread, worked and completed with `body` as the result. */
  const complete = async (id: string, body: string) => {
    await run(
      Effect.gen(function* () {
        const tickets = yield* TicketRepository;
        const ticket: Ticket = {
          id,
          projectId: "p1",
          status: "in_progress",
          title: id,
          intent: null,
          inputSummary: id,
          priority: null,
          workerType: "local",
          workerId: "w1",
          requester: null,
          result: null,
          error: null,
          createdAt: at(),
          assignedAt: at(),
          startedAt: at(),
          lastActivityAt: at(),
          completedAt: null,
          updatedAt: at(),
        };
        yield* tickets.insert(ticket);
        yield* tickets.linkThread({
          ticketId: id,
          channelType: "discord",
          channelId: "chan-1",
          threadId: `thread-${id}`,
          createdAt: at(),
        });
        yield* tickets.appendEvent({
          id: `${id}-created`,
          ticketId: id,
          type: "created",
          actor: "coordinator",
          actorId: null,
          body: "please",
          payload: { channelType: "discord", sender: { id: ADA.id, name: "Ada" } },
          createdAt: at(),
        });
      }),
    );
    await finish(id, body);
  };

  /** Ada follows up on a completed ticket, and its Worker takes it again. */
  const reopen = (id: string) =>
    run(
      Effect.gen(function* () {
        const tickets = yield* TicketRepository;
        yield* tickets.reopen(id, at());
        yield* tickets.assign(id, { workerType: "local", workerId: "w1" }, at());
        yield* tickets.claim(id, "w1", at());
      }),
    );

  /** One run of the job; resolves to the number of queries it ran. */
  const tick = async () => {
    counter.queries = 0;
    await run(checkPullRequests({ fetch }));
    return counter.queries;
  };

  /** The PRs polled since the last call. */
  const polled = () => github.polled.splice(0);

  return {
    github,
    clock,
    sent: gateway.sent,
    complete,
    finish,
    reopen,
    tick,
    polled,
    events: (id: string) => run(Effect.flatMap(TicketRepository, (t) => t.listEvents(id))),
    migrate: () => migrate(db, { migrationsFolder }),
    dispose: () => runtime.dispose(),
  };
};

let harness: ReturnType<typeof makeHarness>;
afterEach(async () => {
  await harness?.dispose();
});

describe("checkPullRequests", () => {
  it.each([
    ["no PR link", (_n: number) => "Done."],
    ["an open PR", (n: number) => `Opened ${pr(n)}`],
  ])(
    "runs as many queries per tick for 400 completed tickets with %s as for 40",
    async (_shape, body) => {
      const queries: number[] = [];
      for (const count of [40, 400]) {
        harness = makeHarness();
        for (let n = 1; n <= count; n++) {
          harness.github.pulls.set(pr(n), { merged: false, state: "open" });
          await harness.complete(`t${n}`, body(n));
        }
        queries.push(await harness.tick());
        await harness.dispose();
      }
      expect(queries[1]).toBe(queries[0]);
      expect(queries[1]).toBeLessThanOrEqual(100);
    },
  );

  it("still polls every completed ticket's PR, a few tickets per run", async () => {
    harness = makeHarness();
    for (let n = 1; n <= 100; n++) {
      harness.github.pulls.set(pr(n), { merged: false, state: "open" });
      await harness.complete(`t${n}`, `Opened ${pr(n)}`);
    }
    const polled = new Set<string>();
    for (let run = 0; run < 100 && polled.size < 100; run++) {
      await harness.tick();
      for (const url of harness.polled()) polled.add(url);
      harness.clock.now += MINUTE;
    }
    expect(polled.size).toBe(100);
  });

  it("posts a merged PR once in its thread, records it, and stops polling it", async () => {
    harness = makeHarness();
    harness.github.pulls.set(pr(1), { merged: false, state: "open" });
    harness.github.pulls.set(pr(2), { merged: false, state: "open" });
    await harness.complete("t1", `Done: ${pr(1)} and ${pr(2)}/files`);
    await harness.tick();
    expect(harness.polled()).toEqual([pr(1), pr(2)]);
    expect(harness.sent).toEqual([]);

    harness.github.pulls.set(pr(1), { merged: true, state: "closed" });
    harness.clock.now += HOUR;
    await Promise.all([harness.tick(), harness.tick()]);
    expect(harness.sent).toEqual([
      {
        channelType: "discord",
        channelId: "chan-1",
        threadId: "thread-t1",
        content: `PR merged: ${pr(1)}`,
      },
    ]);
    expect((await harness.events("t1")).at(-1)?.payload).toEqual({
      kind: "pull_request_settled",
      url: pr(1),
      merged: true,
    });

    harness.polled();
    harness.clock.now += HOUR;
    await harness.tick();
    expect(harness.polled()).toEqual([pr(2)]);
    harness.github.pulls.set(pr(2), { merged: true, state: "closed" });
    harness.clock.now += HOUR;
    await harness.tick();
    expect(harness.sent.map((reply) => reply.content)).toEqual([
      `PR merged: ${pr(1)}`,
      `PR merged: ${pr(2)}`,
    ]);

    harness.polled();
    harness.clock.now += 24 * HOUR;
    await harness.tick();
    expect(harness.polled()).toEqual([]);
  });

  it("stops polling a PR closed without merging, with a record and no notice", async () => {
    harness = makeHarness();
    harness.github.pulls.set(pr(1), { merged: false, state: "closed" });
    await harness.complete("t1", `Done: ${pr(1)}`);
    await harness.tick();
    expect(harness.polled()).toEqual([pr(1)]);
    expect(harness.sent).toEqual([]);
    expect((await harness.events("t1")).at(-1)).toMatchObject({
      body: `PR closed without merging: ${pr(1)}`,
      payload: { kind: "pull_request_settled", url: pr(1), merged: false },
    });

    harness.clock.now += 24 * HOUR;
    await harness.tick();
    expect(harness.polled()).toEqual([]);
  });

  it("checks a PR again later when GitHub can't be reached", async () => {
    harness = makeHarness();
    harness.github.pulls.set(pr(1), { merged: true, state: "closed" });
    harness.github.down = true;
    await harness.complete("t1", `Done: ${pr(1)}`);
    await harness.tick();
    expect(harness.polled()).toEqual([pr(1)]);
    expect(harness.sent).toEqual([]);

    harness.github.down = false;
    harness.clock.now += HOUR;
    await harness.tick();
    expect(harness.sent.map((reply) => reply.content)).toEqual([`PR merged: ${pr(1)}`]);
  });

  it("waits twice as long after each check of an open PR, at most an hour", async () => {
    harness = makeHarness();
    harness.github.pulls.set(pr(1), { merged: false, state: "open" });
    await harness.complete("t1", `Done: ${pr(1)}`);
    const minutes: number[] = [];
    for (let minute = 0; minute <= 4 * 60; minute++) {
      harness.clock.now = T0 + minute * MINUTE;
      await harness.tick();
      if (harness.polled().length) minutes.push(minute);
    }
    expect(minutes).toEqual([0, 1, 3, 7, 15, 31, 63, 123, 183]);

    // Still hourly after many more checks: the wait never wraps around.
    harness.clock.now = T0 + 183 * MINUTE;
    for (let check = 0; check < 60; check++) {
      harness.clock.now += HOUR;
      await harness.tick();
      expect(harness.polled()).toEqual([pr(1)]);
    }
    harness.clock.now += MINUTE;
    await harness.tick();
    expect(harness.polled()).toEqual([]);
  });

  it("polls a reopened ticket only once it completes again, and at once then", async () => {
    harness = makeHarness();
    harness.github.pulls.set(pr(1), { merged: false, state: "open" });
    harness.github.pulls.set(pr(2), { merged: false, state: "open" });
    await harness.complete("t1", `Done: ${pr(1)}`);
    await harness.tick();
    expect(harness.polled()).toEqual([pr(1)]);

    await harness.reopen("t1");
    harness.clock.now += 2 * HOUR;
    await harness.tick();
    expect(harness.polled()).toEqual([]);

    await harness.finish("t1", `Follow-up: ${pr(2)}`);
    await harness.tick();
    expect(harness.polled()).toEqual([pr(1), pr(2)]);
  });

  it("polls tickets completed before the upgrade", async () => {
    // The database as it was before `pull_request_checks`: every migration older than it.
    const before = mkdtempSync(join(tmpdir(), "pull-request-checks-"));
    try {
      const all = readdirSync(migrationsFolder).sort();
      const index = all.findIndex((name) => name.endsWith("_pull_request_checks"));
      for (const name of all.slice(0, index))
        cpSync(join(migrationsFolder, name), join(before, name), { recursive: true });
      harness = makeHarness(before);
      harness.github.pulls.set(pr(1), { merged: true, state: "closed" });
      await harness.complete("t1", `Done: ${pr(1)}`);
      await harness.complete("t2", "Done, no PR.");
      harness.migrate();
      await harness.tick();
      expect(harness.polled()).toEqual([pr(1)]);
      expect(harness.sent.map((reply) => reply.content)).toEqual([`PR merged: ${pr(1)}`]);
    } finally {
      rmSync(before, { recursive: true, force: true });
    }
  });
});
