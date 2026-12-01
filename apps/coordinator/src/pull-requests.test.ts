import { Database } from "bun:sqlite";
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
const ADA = { channelType: "discord", id: "u-ada" } as const;
const pr = (n: number) => `https://github.com/acme/web/pull/${n}`;

/**
 * The real migrations and repositories on an in-memory SQLite, counting every query, with a fake
 * GitHub (`github`), a recording channel gateway and a clock the test moves.
 */
const makeHarness = () => {
  const sqlite = new Database(":memory:");
  sqlite.run("PRAGMA foreign_keys = ON");
  const counter = { queries: 0 };
  const db = drizzle({ client: sqlite, logger: { logQuery: () => void counter.queries++ } });
  migrate(db, { migrationsFolder });
  db.insert(schema.orgs)
    .values({ id: "o1", name: "Org", createdAt: new Date(T0).toISOString() })
    .run();
  db.insert(schema.projects)
    .values({
      id: "p1",
      orgId: "o1",
      name: "P",
      customInstructions: "",
      status: "active",
      createdAt: new Date(T0).toISOString(),
      updatedAt: new Date(T0).toISOString(),
    })
    .run();
  const gateway = makeChannelGatewayRecording();
  const connections = makeUserConnectionsInMemory();
  connections.link(ADA, "github", "gh-token");
  const clock = { now: T0 };
  const github = {
    calls: [] as string[],
    pulls: new Map<string, { merged: boolean; state: string }>(),
  };
  const fetch = (async (input: string) => {
    const url = String(input);
    github.calls.push(url);
    const [, repo, number] = /repos\/acme\/(\w+)\/pulls\/(\d+)$/.exec(url)!;
    const pull = github.pulls.get(`https://github.com/acme/${repo}/pull/${number}`);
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

  /** A Worker finished ticket `id` in its own thread, reporting `body` as its result. */
  const complete = (id: string, body: string) =>
    run(
      Effect.gen(function* () {
        const tickets = yield* TicketRepository;
        const at = new Date(clock.now).toISOString();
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
          createdAt: at,
          assignedAt: at,
          startedAt: at,
          lastActivityAt: at,
          completedAt: null,
          updatedAt: at,
        };
        yield* tickets.insert(ticket);
        yield* tickets.linkThread({
          ticketId: id,
          channelType: "discord",
          channelId: "chan-1",
          threadId: `thread-${id}`,
          createdAt: at,
        });
        const event = { ticketId: id, actorId: null, createdAt: at } as const;
        yield* tickets.appendEvent({
          ...event,
          id: `${id}-created`,
          type: "created",
          actor: "coordinator",
          body: "please",
          payload: { channelType: "discord", sender: { id: ADA.id, name: "Ada" } },
        });
        yield* tickets.appendEvent({
          ...event,
          id: `${id}-result`,
          type: "result",
          actor: "worker",
          body,
          payload: null,
        });
        yield* tickets.updateStatus(id, "completed", at);
      }),
    );

  /** One tick of the job; resolves to the number of queries it ran. */
  const tick = async () => {
    counter.queries = 0;
    await run(checkPullRequests({ fetch }));
    return counter.queries;
  };

  return { sqlite, gateway, github, clock, complete, tick, dispose: () => runtime.dispose() };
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
});
