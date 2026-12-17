import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentRuntime,
  AgentRuntimeError,
  ClassifierError,
  proposeKbEdits,
  IntentClassifier,
  TicketRepository,
  WorkerRepository,
  writeMemory,
} from "@project-os/core";
import { LocalLive, openLocalDb } from "@project-os/infra-local";
import {
  classifierReturning,
  makeChannelDigesterRecording,
  makeChatAcknowledgerFake,
  makeTestLayer,
} from "@project-os/testing";
import { Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { Access } from "../access.ts";

import { type HandleInboundConfig, type HttpEnv, httpRoutes } from "./routes.ts";

/** Takes every caller for an Operator, for tests of the routes alone. */
const OPERATOR: Access = {
  caller: async () => ({ kind: "user", userId: "u-op", name: "Op", role: "admin" }),
  personOf: async () => undefined,
};

const T0 = "2026-11-04T00:00:00.000Z";
const disposers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  await Promise.all(disposers.splice(0).map((d) => d()));
});

const appFor = (layer: Layer.Layer<HttpEnv>, inbound?: HandleInboundConfig) => {
  const runtime = ManagedRuntime.make(layer);
  disposers.push(() => runtime.dispose());
  return httpRoutes({
    run: (effect) => runtime.runPromise(effect),
    orgId: "o1",
    access: OPERATOR,
    ...(inbound && { inbound }),
  });
};

type App = ReturnType<typeof appFor>;
const call = async (app: App, method: string, path: string, body?: unknown) => {
  const res = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    }),
  );
  return { status: res.status, body: (await res.json()) as any };
};

const inbound = (overrides: Record<string, unknown> = {}) => ({
  channelType: "discord",
  externalId: "m1",
  channelId: "c1",
  sender: { id: "u1" },
  content: "please build a thing",
  raw: {},
  receivedAt: T0,
  ...overrides,
});

const setup = (config?: HandleInboundConfig) => {
  const { layer, sent } = makeTestLayer({
    classifier: classifierReturning("new_request"),
    sandboxPool: [{ workerType: "daytona_pi" }],
  });
  return { app: appFor(layer, config), sent };
};

const linkedProject = async (app: App, source: Record<string, unknown> = {}) => {
  const project = await call(app, "POST", "/projects", { name: "Acme" });
  const linked = await call(app, "POST", `/projects/${project.body.project.id}/sources`, {
    type: "discord_channel",
    externalId: "c1",
    name: "#acme",
    alias: "acme",
    ...source,
  });
  return { project: project.body.project, source: linked.body };
};

describe("projects and sources", () => {
  it("creates and lists projects", async () => {
    const { app } = setup();
    const created = await call(app, "POST", "/projects", {
      name: "Acme",
      slug: "acme",
      customInstructions: "Be brief",
    });
    expect(created.status).toBe(201);
    expect(created.body.project).toMatchObject({
      name: "Acme",
      slug: "acme",
      customInstructions: "Be brief",
      status: "active",
      createdAt: T0,
    });
    const list = await call(app, "GET", "/projects");
    expect(list.body).toEqual([created.body.project]);
  });

  it("defaults optional project fields, puts the project in the Coordinator's org, makes no channel", async () => {
    const { layer, createdChannels } = makeTestLayer();
    const app = appFor(layer);
    const created = await call(app, "POST", "/projects", { name: "Acme" });
    expect(created.body).toMatchObject({
      project: { orgId: "o1", slug: null, customInstructions: "" },
      source: null,
      channelError: null,
    });
    expect(createdChannels).toEqual([]);
  });

  it("creates the project's Discord channel and makes it the reply channel when asked", async () => {
    const { layer, createdChannels } = makeTestLayer();
    const app = appFor(layer);
    const created = await call(app, "POST", "/projects", { name: "Acme", createChannel: true });
    expect(created.status).toBe(201);
    expect(createdChannels).toMatchObject([{ channelType: "discord", name: "Acme" }]);
    expect(created.body).toMatchObject({
      source: { type: "discord_channel", externalId: "chan-1", isDefaultResponse: true },
      channelError: null,
    });
    const got = await call(app, "GET", `/projects/${created.body.project.id}`);
    expect(got.body.sources).toMatchObject([{ externalId: "chan-1", isDefaultResponse: true }]);
  });

  it("keeps the project and says why when its channel can't be created", async () => {
    const app = appFor(makeTestLayer({ failChannelCreate: "Missing Permissions" }).layer);
    const created = await call(app, "POST", "/projects", { name: "Acme", createChannel: true });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ source: null, channelError: "Missing Permissions" });
    expect((await call(app, "GET", "/projects")).body).toHaveLength(1);
  });

  it("rejects an invalid project body with 400", async () => {
    const { app } = setup();
    const res = await call(app, "POST", "/projects", { name: "" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("SchemaError");
  });

  it("patches project settings and leaves omitted fields alone", async () => {
    const { app } = setup();
    const created = await call(app, "POST", "/projects", {
      name: "Acme",
      customInstructions: "Be brief",
    });
    const res = await call(app, "PATCH", `/projects/${created.body.project.id}`, {
      name: "Acme 2",
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: "Acme 2", customInstructions: "Be brief" });
    const got = await call(app, "GET", `/projects/${created.body.project.id}`);
    expect(got.body.project.name).toBe("Acme 2");
  });

  it("rejects an empty project name and 404s an unknown project on PATCH", async () => {
    const { app } = setup();
    const created = await call(app, "POST", "/projects", { name: "Acme" });
    expect(
      (await call(app, "PATCH", `/projects/${created.body.project.id}`, { name: "" })).status,
    ).toBe(400);
    expect((await call(app, "PATCH", "/projects/nope", { name: "x" })).status).toBe(404);
  });

  it("links a source, optionally as the default response", async () => {
    const { app } = setup();
    const { project, source } = await linkedProject(app, { isDefaultResponse: true });
    expect(source).toMatchObject({
      projectId: project.id,
      type: "discord_channel",
      direction: "both",
      isDefaultResponse: true,
      status: "active",
    });
  });

  it("links a non-default source without touching the default flag", async () => {
    const { app } = setup();
    const { source } = await linkedProject(app);
    expect(source.isDefaultResponse).toBe(false);
  });

  it("404s when linking a source to an unknown project", async () => {
    const { app } = setup();
    const res = await call(app, "POST", "/projects/nope/sources", {
      type: "discord_channel",
      externalId: "c1",
      name: "x",
      alias: "x",
    });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("ProjectNotFound");
  });

  it("409s when the channel is already linked", async () => {
    const { app } = setup();
    await linkedProject(app);
    const other = await call(app, "POST", "/projects", { name: "Other" });
    const res = await call(app, "POST", `/projects/${other.body.project.id}/sources`, {
      type: "discord_channel",
      externalId: "c1",
      name: "dup",
      alias: "dup",
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("SourceAlreadyLinked");
  });

  it("normalizes a pasted GitHub link and 400s one that isn't a repo", async () => {
    const { app } = setup();
    const { project } = await linkedProject(app);
    const add = (externalId: string, alias: string) =>
      call(app, "POST", `/projects/${project.id}/sources`, {
        type: "github_repo",
        externalId,
        name: externalId,
        alias,
      });
    expect(await add("github.com/acme/web", "web")).toMatchObject({
      status: 201,
      body: { externalId: "acme/web", name: "acme/web" },
    });
    expect(await add("github.com/acme", "nope")).toMatchObject({
      status: 400,
      body: { error: "InvalidSourceLink" },
    });
  });

  it("requires an alias, unique and well-formed within the project", async () => {
    const { app } = setup();
    const { project } = await linkedProject(app, { description: "  where the team talks  " });
    const add = (body: Record<string, unknown>) =>
      call(app, "POST", `/projects/${project.id}/sources`, {
        type: "github_repo",
        externalId: "acme/web",
        name: "acme/web",
        ...body,
      });
    expect((await add({})).status).toBe(400);
    expect(await add({ alias: "not ok!" })).toMatchObject({
      status: 400,
      body: { error: "InvalidSourceAlias" },
    });
    expect(await add({ alias: " Web Site " })).toMatchObject({
      status: 201,
      body: { alias: "web-site", description: null },
    });
    expect(await add({ externalId: "acme/api", alias: "WEB-SITE" })).toMatchObject({
      status: 409,
      body: { error: "SourceAliasTaken" },
    });
    const got = await call(app, "GET", `/projects/${project.id}`);
    expect(got.body.sources.map((s: { alias: string }) => s.alias).toSorted()).toEqual([
      "acme",
      "web-site",
    ]);
    expect(got.body.sources.find((s: { alias: string }) => s.alias === "acme").description).toBe(
      "where the team talks",
    );
  });

  it("PATCHes a source's alias and description", async () => {
    const { app } = setup();
    const { project, source } = await linkedProject(app);
    await call(app, "POST", `/projects/${project.id}/sources`, {
      type: "github_repo",
      externalId: "acme/web",
      name: "acme/web",
      alias: "web",
    });
    const patch = (body: Record<string, unknown>, id = source.id) =>
      call(app, "PATCH", `/projects/${project.id}/sources/${id}`, body);

    expect(await patch({ alias: "Team Chat", description: "daily chatter" })).toMatchObject({
      status: 200,
      body: { alias: "team-chat", description: "daily chatter" },
    });
    expect(await patch({ description: null })).toMatchObject({
      body: { alias: "team-chat", description: null },
    });
    await call(app, "POST", `/projects/${project.id}/sources`, {
      type: source.type,
      externalId: "c-ops",
      name: "#ops",
      alias: "ops",
    });
    expect(await patch({ alias: "ops" })).toMatchObject({
      status: 409,
      body: { error: "SourceAliasTaken" },
    });
    expect((await patch({ alias: "team-chat" })).status).toBe(200);
    expect((await patch({ alias: "x" }, "nope")).status).toBe(404);
  });

  it("DELETEs a source, so its channel can be linked again, and 404s unknown ones", async () => {
    const { app } = setup();
    const { project, source } = await linkedProject(app);
    const other = await call(app, "POST", "/projects", { name: "Other" });
    const url = (projectId: string, id = source.id) => `/projects/${projectId}/sources/${id}`;

    expect((await call(app, "DELETE", url(other.body.project.id))).status).toBe(404);
    expect(await call(app, "DELETE", url(project.id))).toMatchObject({
      status: 200,
      body: { id: source.id, externalId: source.externalId },
    });
    expect((await call(app, "DELETE", url(project.id))).status).toBe(404);
    expect((await call(app, "GET", `/projects/${project.id}`)).body.sources).toEqual([]);
    const relinked = await call(app, "POST", `/projects/${other.body.project.id}/sources`, {
      type: source.type,
      externalId: source.externalId,
      name: source.name,
      alias: "chat",
    });
    expect(relinked.status).toBe(201);
  });

  it("rejects an invalid source body with 400", async () => {
    const { app } = setup();
    const { project } = await linkedProject(app);
    const res = await call(app, "POST", `/projects/${project.id}/sources`, { type: "bogus" });
    expect(res.status).toBe(400);
  });
});

describe("POST /inbound", () => {
  it("rejects a message that violates the contract with 400", async () => {
    const { app } = setup();
    const res = await call(app, "POST", "/inbound", { content: "hi" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("SchemaError");
  });

  it("502s when the intent classifier fails", async () => {
    const { layer } = makeTestLayer();
    const failing = Layer.succeed(IntentClassifier, {
      classify: () => Effect.fail(new ClassifierError({ message: "down" })),
    });
    const app = appFor(Layer.provideMerge(failing, layer) as Layer.Layer<HttpEnv>);
    await linkedProject(app);
    const res = await call(app, "POST", "/inbound", inbound());
    expect(res).toMatchObject({ status: 502, body: { error: "ClassifierError" } });
  });

  it("reports unlinked channels", async () => {
    const { app } = setup();
    const res = await call(app, "POST", "/inbound", inbound());
    expect(res).toMatchObject({ status: 200, body: { kind: "unlinked" } });
  });

  it("turns a message in a linked channel into a ticket, visible through the admin API", async () => {
    const { app } = setup();
    const { project } = await linkedProject(app);
    const res = await call(app, "POST", "/inbound", inbound());
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe("ticket_created");
    const ticketId = res.body.ticket.id;

    const list = await call(app, "GET", `/projects/${project.id}/tickets`);
    expect(list.body.map((t: { id: string }) => t.id)).toEqual([ticketId]);

    const detail = await call(app, "GET", `/tickets/${ticketId}`);
    expect(detail.body.ticket).toMatchObject({ id: ticketId, projectId: project.id });
    expect(detail.body.events.map((e: { type: string }) => e.type)).toEqual([
      "created",
      "assigned",
    ]);
  });

  it("deduplicates redelivered messages", async () => {
    const { app } = setup();
    await linkedProject(app);
    await call(app, "POST", "/inbound", inbound());
    const again = await call(app, "POST", "/inbound", inbound());
    expect(again.body).toEqual({ kind: "duplicate" });
  });

  it("applies the configured HandleInboundConfig", async () => {
    const { app } = setup({ requireMention: true });
    await linkedProject(app);
    const res = await call(app, "POST", "/inbound", inbound());
    expect(res.body).toEqual({ kind: "not_mentioned" });
  });
});

describe("tickets", () => {
  it("404s for unknown tickets and unknown projects", async () => {
    const { app } = setup();
    const ticket = await call(app, "GET", "/tickets/nope");
    expect(ticket).toMatchObject({ status: 404, body: { error: "TicketNotFound" } });
    const tickets = await call(app, "GET", "/projects/nope/tickets");
    expect(tickets).toMatchObject({ status: 404, body: { error: "ProjectNotFound" } });
  });

  it("only lists tickets of the requested project", async () => {
    const { app } = setup();
    await linkedProject(app);
    await call(app, "POST", "/inbound", inbound());
    const other = await call(app, "POST", "/projects", { name: "Other" });
    const list = await call(app, "GET", `/projects/${other.body.project.id}/tickets`);
    expect(list.body).toEqual([]);
  });

  const createTicket = async (app: App) => {
    await linkedProject(app, { isDefaultResponse: true });
    const res = await call(app, "POST", "/inbound", inbound());
    return res.body.ticket.id as string;
  };

  it("completing a ticket composes the reply and posts it in the ticket's thread", async () => {
    const { app, sent } = setup();
    const id = await createTicket(app);
    sent.length = 0;
    const started = await call(app, "POST", `/tickets/${id}/status`, { status: "in_progress" });
    expect(started.status).toBe(200);
    expect(sent).toHaveLength(0);

    const done = await call(app, "POST", `/tickets/${id}/status`, { status: "completed" });
    expect(done.body.status).toBe("completed");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      channelType: "discord",
      channelId: "c1",
      threadId: "thread-1",
    });
  });

  it("posts a plain failure notice, not a composed reply, when a ticket fails", async () => {
    const { app, sent } = setup();
    const id = await createTicket(app);
    sent.length = 0;
    const res = await call(app, "POST", `/tickets/${id}/status`, {
      status: "failed",
      error: "boom",
    });
    expect(res.body).toMatchObject({ status: "failed", error: "boom" });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content).toContain("boom");
  });

  it("audits a status change as the Operator who made it", async () => {
    const { app } = setup();
    const id = await createTicket(app);
    await call(app, "POST", `/tickets/${id}/status`, { status: "cancelled" });
    const log = await call(app, "GET", "/audit?kind=ticket");
    const changed = log.body.entries.find((e: any) => e.action === "status_changed");
    expect(changed).toMatchObject({ actorType: "person", actorId: "u-op", actorName: "Op" });
  });

  it("409s on an invalid transition and 404s on unknown tickets", async () => {
    const { app } = setup();
    const id = await createTicket(app);
    const bad = await call(app, "POST", `/tickets/${id}/status`, { status: "completed" });
    expect(bad).toMatchObject({ status: 409, body: { error: "InvalidTransition" } });
    const missing = await call(app, "POST", "/tickets/nope/status", { status: "failed" });
    expect(missing.status).toBe(404);
  });

  it("502s when the agent runtime fails while composing the reply", async () => {
    const { layer } = makeTestLayer({
      classifier: classifierReturning("new_request"),
      sandboxPool: [{ workerType: "daytona_pi" }],
    });
    const failing = Layer.succeed(AgentRuntime, {
      respond: () => Effect.fail(new AgentRuntimeError({ message: "down" })),
    });
    const app = appFor(Layer.provideMerge(failing, layer) as Layer.Layer<HttpEnv>);
    const id = await createTicket(app);
    await call(app, "POST", `/tickets/${id}/status`, { status: "in_progress" });
    const res = await call(app, "POST", `/tickets/${id}/status`, { status: "completed" });
    expect(res).toMatchObject({ status: 502, body: { error: "AgentRuntimeError" } });
  });

  it("rejects an unknown status with 400", async () => {
    const { app } = setup();
    const res = await call(app, "POST", "/tickets/x/status", { status: "bogus" });
    expect(res.status).toBe(400);
  });
});

describe("dashboard reads", () => {
  const seeded = () => {
    const { layer } = makeTestLayer();
    const runtime = ManagedRuntime.make(layer);
    disposers.push(() => runtime.dispose());
    const app = httpRoutes({
      run: (effect) => runtime.runPromise(effect),
      orgId: "o1",
      access: OPERATOR,
    });
    return { app, runtime };
  };

  it("returns a project with its sources, and 404s for unknown projects", async () => {
    const { app } = setup();
    const { project, source } = await linkedProject(app);
    const res = await call(app, "GET", `/projects/${project.id}`);
    expect(res).toEqual({ status: 200, body: { project, sources: [source] } });
    const missing = await call(app, "GET", "/projects/nope");
    expect(missing).toMatchObject({ status: 404, body: { error: "ProjectNotFound" } });
  });

  it("lists a project's memory, and 404s for unknown projects", async () => {
    const { app, runtime } = seeded();
    const { project } = await linkedProject(app);
    await runtime.runPromise(
      writeMemory({ projectId: project.id, type: "note", title: "Stack", content: "Bun" }),
    );
    const res = await call(app, "GET", `/projects/${project.id}/memory`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject([{ projectId: project.id, title: "Stack", content: "Bun" }]);
    const missing = await call(app, "GET", "/projects/nope/memory");
    expect(missing).toMatchObject({ status: 404, body: { error: "ProjectNotFound" } });
  });

  it("lists workers with online/offline derived from lastSeenAt", async () => {
    const { app, runtime } = seeded();
    const beat = (workerId: string, at: string) =>
      runtime.runPromise(
        Effect.flatMap(WorkerRepository, (repo) =>
          repo.heartbeat({ workerId, workerType: "local", ticketId: null, at }),
        ),
      );
    await beat("fresh", T0);
    await beat("stale", "2026-11-03T23:00:00.000Z");
    const res = await call(app, "GET", "/workers");
    expect(res.status).toBe(200);
    expect(res.body.map((w: { id: string; status: string }) => [w.id, w.status]).sort()).toEqual([
      ["fresh", "online"],
      ["stale", "offline"],
    ]);
  });
});

describe("GET /members", () => {
  it("answers 501 until a member list is wired in", async () => {
    const { layer } = makeTestLayer();
    const res = await call(appFor(layer), "GET", "/members");
    expect(res).toMatchObject({ status: 501, body: { error: expect.stringContaining("member") } });
  });

  it("returns what the member list gives", async () => {
    const { layer } = makeTestLayer();
    const runtime = ManagedRuntime.make(layer);
    disposers.push(() => runtime.dispose());
    const list = [{ key: "u1", name: "Ada" }];
    const app = httpRoutes({
      run: (effect) => runtime.runPromise(effect),
      orgId: "o1",
      access: OPERATOR,
      members: async () => list as never,
    });
    expect(await call(app, "GET", "/members")).toEqual({ status: 200, body: list });
  });
});

describe("POST /members/:key/role", () => {
  const appWith = (setRole?: (id: string, role: "admin" | "member") => Promise<any>) => {
    const { layer } = makeTestLayer();
    const runtime = ManagedRuntime.make(layer);
    disposers.push(() => runtime.dispose());
    return httpRoutes({
      run: (effect) => runtime.runPromise(effect),
      orgId: "o1",
      access: OPERATOR,
      ...(setRole && { setRole }),
    });
  };

  it("answers 501 until roles are wired in", async () => {
    const res = await call(appWith(), "POST", "/members/u1/role", { role: "admin" });
    expect(res.status).toBe(501);
  });

  it("rejects a role that does not exist", async () => {
    const app = appWith(async () => "ok");
    expect((await call(app, "POST", "/members/u1/role", { role: "owner" })).status).toBe(400);
    expect((await call(app, "POST", "/members/u1/role")).status).toBe(400);
  });

  it("maps the outcomes to 200, 404 and 409", async () => {
    const outcomes = { ok: 200, not_found: 404, last_admin: 409 } as const;
    for (const [outcome, status] of Object.entries(outcomes)) {
      const app = appWith(async () => outcome);
      const res = await call(app, "POST", "/members/u1/role", { role: "member" });
      expect(res.status, outcome).toBe(status);
    }
    const ok = await call(
      appWith(async () => "ok"),
      "POST",
      "/members/u1/role",
      { role: "admin" },
    );
    expect(ok.body).toEqual({ role: "admin" });
  });
});

describe("ticket scope by role", () => {
  it("shows an operator whose role lacks ticket:read no ticket unless their person is involved", async () => {
    const { layer } = makeTestLayer();
    const runtime = ManagedRuntime.make(layer);
    disposers.push(() => runtime.dispose());
    const noPerson: Access = {
      caller: async () => ({ kind: "user", userId: "u-m", name: "M", role: "member" }),
      personOf: async () => undefined,
    };
    const asMember = httpRoutes({
      run: (e) => runtime.runPromise(e),
      orgId: "o1",
      access: noPerson,
    });
    expect(await call(asMember, "GET", "/tickets/t1")).toMatchObject({
      status: 404,
      body: { error: "TicketNotFound" },
    });
    expect((await call(asMember, "GET", "/tickets/t1/attachments")).status).toBe(404);
  });
});

describe("/shared-accounts", () => {
  it("answers 501 until account linking is wired in", async () => {
    const { layer } = makeTestLayer();
    const app = appFor(layer);
    const calls: Array<[string, string, unknown?]> = [
      ["GET", "/shared-accounts"],
      ["POST", "/shared-accounts", { provider: "github", label: "Bot" }],
      ["POST", "/shared-accounts/s1/connect"],
      ["DELETE", "/shared-accounts/s1"],
      ["POST", "/shared-accounts/assignments", {}],
    ];
    for (const [method, path, body] of calls) {
      expect(await call(app, method, path, body), `${method} ${path}`).toMatchObject({
        status: 501,
      });
    }
  });
});

describe("POST /tickets/:id/assign", () => {
  const withStuckTicket = async () => {
    const { layer } = makeTestLayer();
    const runtime = ManagedRuntime.make(layer);
    disposers.push(() => runtime.dispose());
    const app = httpRoutes({
      run: (effect) => runtime.runPromise(effect),
      orgId: "o1",
      access: OPERATOR,
    });
    await runtime.runPromise(
      Effect.gen(function* () {
        yield* (yield* TicketRepository).insert({
          id: "t1",
          projectId: "p1",
          status: "in_progress",
          title: "x",
          intent: null,
          inputSummary: "x",
          priority: null,
          workerType: "local",
          workerId: "old",
          requester: null,
          result: null,
          error: null,
          createdAt: T0,
          assignedAt: T0,
          startedAt: T0,
          lastActivityAt: T0,
          completedAt: null,
          updatedAt: T0,
        });
        yield* (yield* WorkerRepository).register({
          id: "new",
          workerType: "local",
          owner: null,
          name: "box",
          secretHash: "h",
          at: T0,
        });
      }),
    );
    return app;
  };

  it("reassigns the ticket to the worker, noting the Operator in its events", async () => {
    const app = await withStuckTicket();
    const res = await call(app, "POST", "/tickets/t1/assign", { workerId: "new" });
    expect(res).toMatchObject({ status: 200, body: { status: "assigned", workerId: "new" } });
    const detail = await call(app, "GET", "/tickets/t1");
    expect(detail.body.events.at(-1)).toMatchObject({
      type: "assigned",
      body: "Reassigned from old to box by Op",
    });
  });

  it("400s without a worker, 404s an unknown worker or ticket, 409s the same worker", async () => {
    const app = await withStuckTicket();
    expect((await call(app, "POST", "/tickets/t1/assign", {})).status).toBe(400);
    const worker = await call(app, "POST", "/tickets/t1/assign", { workerId: "nope" });
    expect(worker).toMatchObject({ status: 404, body: { error: "WorkerNotFound" } });
    const ticket = await call(app, "POST", "/tickets/nope/assign", { workerId: "new" });
    expect(ticket).toMatchObject({ status: 404, body: { error: "TicketNotFound" } });
    await call(app, "POST", "/tickets/t1/assign", { workerId: "new" });
    const again = await call(app, "POST", "/tickets/t1/assign", { workerId: "new" });
    expect(again).toMatchObject({ status: 409, body: { error: "InvalidTransition" } });
  });
});

describe("GET /activity", () => {
  it("returns in-flight tickets with origin and reply channel, their events, and workers", async () => {
    const { app } = setup();
    await linkedProject(app, { isDefaultResponse: true });
    const created = await call(
      app,
      "POST",
      "/inbound",
      inbound({ sender: { id: "u1", name: "mira.k" } }),
    );
    const res = await call(app, "GET", "/activity");
    expect(res.status).toBe(200);
    expect(res.body.now).toBe(T0);
    expect(res.body.tickets).toMatchObject([
      {
        id: created.body.ticket.id,
        status: "assigned",
        origin: { channelType: "discord", sender: { id: "u1", name: "mira.k" } },
        replyChannel: "discord",
      },
    ]);
    expect(res.body.events.map((e: { type: string }) => e.type)).toEqual(["created", "assigned"]);
    expect(res.body.workers).toEqual([]);
  });

  it("only returns what changed since the given time", async () => {
    const { app } = setup();
    await linkedProject(app);
    await call(app, "POST", "/inbound", inbound());
    const later = await call(app, "GET", "/activity?since=2026-11-04T00:00:01.000Z");
    expect(later.body).toMatchObject({ tickets: [], events: [] });
    const same = await call(app, "GET", `/activity?since=${T0}`);
    expect(same.body.events).toHaveLength(2);
  });

  it("rejects a since that is not a timestamp", async () => {
    const { app } = setup();
    const res = await call(app, "GET", "/activity?since=yesterday");
    expect(res.status).toBe(400);
  });
});

describe("with the infra-local Layer (SQLite)", () => {
  it("serves the full flow on a real SQLite file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "coordinator-http-"));
    try {
      const dbPath = join(dir, "test.sqlite");
      const seed = openLocalDb(dbPath);
      seed.sqlite.run(`INSERT INTO orgs (id, name, created_at) VALUES ('o1', 'Org', '${T0}')`);
      seed.sqlite.close();

      const classifier = Layer.succeed(IntentClassifier, {
        classify: () => Effect.succeed({ intent: "new_request", confidence: 1 }),
      });
      const workerLauncher = {
        pool: Effect.succeed([{ workerType: "daytona_pi" as const }]),
        launch: () => Effect.void,
      };
      const app = appFor(
        Layer.mergeAll(
          LocalLive({ dbPath, adapterUrls: {}, workerLauncher }),
          classifier,
          makeChatAcknowledgerFake().layer,
          makeChannelDigesterRecording().layer,
        ),
      );

      const { project } = await linkedProject(app);
      const res = await call(app, "POST", "/inbound", inbound());
      expect(res.body.kind).toBe("ticket_created");
      const list = await call(app, "GET", `/projects/${project.id}/tickets`);
      expect(list.body).toHaveLength(1);
      const detail = await call(app, "GET", `/tickets/${list.body[0].id}`);
      expect(detail.body.events).toHaveLength(2);
      const activity = await call(app, "GET", `/activity?since=${T0}`);
      expect(activity.body.events.map((e: { type: string }) => e.type)).toEqual([
        "created",
        "assigned",
      ]);
    } finally {
      await Promise.all(disposers.splice(0).map((d) => d()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("GET /workers/:id", () => {
  const pooled = () => {
    const { layer } = makeTestLayer({
      classifier: classifierReturning("new_request"),
      sandboxPool: [{ workerType: "daytona_pi" }],
    });
    const runtime = ManagedRuntime.make(layer);
    disposers.push(() => runtime.dispose());
    const app = httpRoutes({
      run: (effect) => runtime.runPromise(effect),
      orgId: "o1",
      access: OPERATOR,
      workerStaleMs: 60_000,
    });
    return { app, runtime };
  };

  it("returns the worker, its status and its tickets, and 404s for unknown workers", async () => {
    const { app, runtime } = pooled();
    await linkedProject(app, { isDefaultResponse: true });
    const created = await call(app, "POST", "/inbound", inbound({ mentionsBot: true }));
    const first = created.body.ticket;
    const second = (
      await call(app, "POST", "/inbound", inbound({ externalId: "m2", mentionsBot: true }))
    ).body.ticket;
    const workerId = first.workerId as string;
    await runtime.runPromise(
      Effect.flatMap(WorkerRepository, (repo) =>
        repo.heartbeat({ workerId, workerType: "daytona_pi", ticketId: first.id, at: T0 }),
      ),
    );
    const other = await call(app, "GET", `/workers/${workerId}`);
    expect(other.body.tickets.map((t: { id: string }) => t.id)).toEqual([first.id]);
    expect(second.workerId).not.toBe(workerId);
    // A second ticket on the same worker, so the list has something to order.
    const later = { ...first, id: "t-later", createdAt: "2026-11-04T01:00:00.000Z" };
    await runtime.runPromise(Effect.flatMap(TicketRepository, (repo) => repo.insert(later)));
    const res = await call(app, "GET", `/workers/${workerId}`);
    expect(res.status).toBe(200);
    expect(res.body.worker).toMatchObject({
      id: workerId,
      status: "online",
      currentTicketId: first.id,
    });
    expect(res.body.tickets.map((t: { id: string }) => t.id)).toEqual([later.id, first.id]);

    const missing = await call(app, "GET", "/workers/nope");
    expect(missing).toMatchObject({ status: 404, body: { error: "WorkerNotFound" } });
  });

  it("reads the worker's audit feed, rejects bad queries, and 404s for unknown workers", async () => {
    const { app, runtime } = pooled();
    await runtime.runPromise(
      Effect.flatMap(WorkerRepository, (repo) =>
        repo.heartbeat({ workerId: "w1", workerType: "local", ticketId: null, at: T0 }),
      ),
    );
    const res = await call(app, "GET", "/workers/w1/audit?kind=worker");
    expect(res).toEqual({ status: 200, body: { entries: [], nextCursor: null } });
    const bad = await call(app, "GET", "/workers/w1/audit?limit=0");
    expect(bad).toMatchObject({ status: 400 });
    const missing = await call(app, "GET", "/workers/nope/audit");
    expect(missing).toMatchObject({ status: 404, body: { error: "WorkerNotFound" } });
  });
});

describe("knowledge base routes", () => {
  const seeded = () => {
    const { layer } = makeTestLayer();
    const runtime = ManagedRuntime.make(layer);
    disposers.push(() => runtime.dispose());
    const app = httpRoutes({
      run: (effect) => runtime.runPromise(effect),
      orgId: "o1",
      access: OPERATOR,
    });
    return { app, runtime };
  };
  const page = { title: "Export", summary: "How export works", body: "A job. See [[glossary]]." };

  it("saves a page as the signed-in admin, reads it back with backlinks, and lists pages", async () => {
    const { app } = seeded();
    const { project } = await linkedProject(app);
    const base = `/projects/${project.id}/knowledge`;
    const saved = await call(app, "PUT", `${base}/pages/export`, { ...page, expectedVersion: 0 });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      page: { slug: "export", version: 1, updatedBy: "u-op" },
      backlinks: [],
    });
    await call(app, "PUT", `${base}/pages/glossary`, { title: "Glossary", summary: "", body: "x" });
    const read = await call(app, "GET", `${base}/pages/glossary`);
    expect(read.body).toMatchObject({ page: { slug: "glossary" }, backlinks: ["export"] });
    const list = await call(app, "GET", `${base}/pages`);
    expect(list.body.map((p: any) => p.slug)).toEqual(["export", "glossary"]);
    const stale = await call(app, "PUT", `${base}/pages/export`, { ...page, expectedVersion: 0 });
    expect(stale).toMatchObject({ status: 409, body: { error: "KbConflict" } });
    const invalid = await call(app, "PUT", `${base}/pages/export`, {
      title: "",
      summary: "",
      body: "",
    });
    expect(invalid.status).toBe(400);
    expect((await call(app, "GET", `${base}/pages/nope`)).status).toBe(404);
  });

  it("lists, accepts, rejects and reverts change batches, and logs them", async () => {
    const { app, runtime } = seeded();
    const { project } = await linkedProject(app);
    const base = `/projects/${project.id}/knowledge`;
    await call(app, "PUT", `${base}/pages/export`, { ...page });
    const propose = (body: string) =>
      runtime.runPromise(
        proposeKbEdits({
          projectId: project.id,
          reason: `Rewrite ${body}`,
          edits: [{ slug: "export", title: "Export", summary: "s", body }],
        }),
      );
    const first = await propose("one");
    const second = await propose("two");

    const proposed = await call(app, "GET", `${base}/changes?status=proposed`);
    expect(proposed.body.map((c: any) => c.change.id)).toEqual([second.change.id, first.change.id]);
    expect(proposed.body[0].revisions[0]).toMatchObject({ slug: "export", bodyAfter: "two" });
    expect((await call(app, "GET", `${base}/changes?status=nope`)).status).toBe(400);
    expect((await call(app, "GET", `${base}/changes`)).body).toHaveLength(3);

    const rejected = await call(app, "POST", `${base}/changes/${second.change.id}/reject`);
    expect(rejected.body.change).toMatchObject({ status: "rejected", decidedBy: "u-op" });
    const accepted = await call(app, "POST", `${base}/changes/${first.change.id}/accept`);
    expect(accepted.body.change.status).toBe("accepted");
    expect((await call(app, "GET", `${base}/pages/export`)).body.page.body).toBe("one");
    const again = await call(app, "POST", `${base}/changes/${first.change.id}/accept`);
    expect(again).toMatchObject({ status: 409, body: { error: "KbChangeNotPending" } });
    const reverted = await call(app, "POST", `${base}/changes/${first.change.id}/revert`);
    expect(reverted.body.change.status).toBe("reverted");
    expect((await call(app, "GET", `${base}/pages/export`)).body.page.body).toBe(page.body);

    const log = await call(app, "GET", `${base}/log`);
    expect(log.body.map((e: any) => e.kind)).toEqual([
      "revert",
      "accept",
      "reject",
      "ingest",
      "ingest",
      "edit",
    ]);
  });

  it("404s for an unknown project, an unknown change, and a change of another project", async () => {
    const { app, runtime } = seeded();
    const { project } = await linkedProject(app);
    const other = await call(app, "POST", "/projects", { name: "Other" });
    const proposed = await runtime.runPromise(
      proposeKbEdits({
        projectId: other.body.project.id,
        reason: "r",
        edits: [{ slug: "a", title: "A", summary: "", body: "x" }],
      }),
    );
    for (const [method, path] of [
      ["GET", "/projects/nope/knowledge/pages"],
      ["GET", "/projects/nope/knowledge/pages/a"],
      ["PUT", "/projects/nope/knowledge/pages/a"],
      ["GET", "/projects/nope/knowledge/changes"],
      ["POST", "/projects/nope/knowledge/changes/c1/accept"],
      ["GET", "/projects/nope/knowledge/log"],
    ] as const) {
      const res = await call(
        app,
        method,
        path,
        method === "PUT" ? { title: "t", summary: "", body: "" } : undefined,
      );
      expect(res).toMatchObject({ status: 404, body: { error: "ProjectNotFound" } });
    }
    const missing = await call(
      app,
      "POST",
      `/projects/${project.id}/knowledge/changes/nope/accept`,
    );
    expect(missing).toMatchObject({ status: 404, body: { error: "KbChangeNotFound" } });
    const foreign = await call(
      app,
      "POST",
      `/projects/${project.id}/knowledge/changes/${proposed.change.id}/revert`,
    );
    expect(foreign).toMatchObject({ status: 404, body: { error: "KbChangeNotFound" } });
  });
});
