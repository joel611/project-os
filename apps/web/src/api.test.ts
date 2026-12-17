import { describe, expect, it, vi } from "vite-plus/test";
import { ApiError, apiBase, describeError, makeApi } from "./api.ts";

const T = "2026-11-05T00:00:00.000Z";

/** A chat's ticket, as the Coordinator answers it. */
const chatTicket = {
  id: "t1",
  projectId: "p1",
  status: "open",
  title: "plan",
  intent: null,
  inputSummary: "plan",
  priority: null,
  workerType: null,
  workerId: null,
  taskTypeId: null,
  requester: null,
  result: null,
  error: null,
  createdAt: T,
  assignedAt: null,
  startedAt: null,
  lastActivityAt: T,
  completedAt: null,
  updatedAt: T,
};
const project = {
  id: "p1",
  orgId: "o1",
  name: "Acme",
  slug: null,
  customInstructions: "",
  defaultResponseChannelId: null,
  channelDigest: true,
  channelDigestNotify: false,
  knowledgeMaintain: false,
  status: "active",
  createdBy: null,
  createdAt: T,
  updatedAt: T,
};

const respond = (status: number, body: unknown, statusText = "") => {
  const calls: string[] = [];
  const fetchFn = (async (url: string) => {
    calls.push(url);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      statusText,
    });
  }) as typeof fetch;
  return { api: makeApi(fetchFn), calls };
};

describe("makeApi", () => {
  it("decodes responses with the contract schemas, under /api", async () => {
    const { api, calls } = respond(200, [project]);
    expect(await api.projects()).toEqual([project]);
    expect(calls).toEqual(["/api/projects"]);
  });

  it("reads who is signed in and their own tickets", async () => {
    const viewer = {
      role: "member",
      permissions: { ticket: ["read-own"] },
      name: "Ada",
      person: null,
    };
    const me = respond(200, viewer);
    expect(await me.api.me()).toEqual(viewer);
    expect(me.calls).toEqual(["/api/me"]);
    const mine = respond(200, { tickets: [], projects: [{ id: "p1", name: "Acme" }] });
    expect(await mine.api.myTickets()).toEqual({
      tickets: [],
      projects: [{ id: "p1", name: "Acme" }],
    });
    expect(mine.calls).toEqual(["/api/me/tickets"]);
  });

  it("reads private chats, and opens a chat's event stream with the token", async () => {
    const ticket = chatTicket;
    const view = { ticket, messages: [] };
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return new Response(
        JSON.stringify(
          url.endsWith("/me/projects")
            ? { projects: [{ id: "p1", name: "Acme" }] }
            : url.endsWith("/me/chats")
              ? init?.method === "POST"
                ? view
                : { chats: [ticket] }
              : view,
        ),
      );
    }) as typeof fetch;
    const api = makeApi(fetchFn, "/api", { token: () => "tok", expired: () => {} });
    expect(await api.chatProjects()).toEqual({ projects: [{ id: "p1", name: "Acme" }] });
    expect((await api.myChats()).chats).toHaveLength(1);
    expect(await api.myChat("t 1")).toEqual(view);
    const controller = new AbortController();
    await api.openChatStream("t 1", controller.signal);
    expect(calls.map(([url]) => url)).toEqual([
      "/api/me/projects",
      "/api/me/chats",
      "/api/me/chats/t%201",
      "/api/me/chats/t%201/stream",
    ]);
    expect(calls.at(-1)![1]).toMatchObject({ headers: { authorization: "Bearer tok" } });
    const anonymous = makeApi(fetchFn, "/api", { token: () => null, expired: () => {} });
    await anonymous.openChatStream("t1", controller.signal);
    expect(calls.at(-1)![1]).toMatchObject({ headers: {} });
  });

  it("reads a chat send's answer as it streams, in the AI SDK chunks it knows", async () => {
    const view = { ticket: chatTicket, messages: [] };
    const sse = [
      { type: "data-chat", data: view },
      { type: "start", messageId: "a1" },
      { type: "text-start", id: "a1" },
      { type: "text-delta", id: "a1", delta: "On it." },
      { type: "reasoning-delta", id: "r1", delta: "a part this page skips" },
      { type: "text-end", id: "a1" },
      { type: "finish" },
    ]
      .map((c) => `data: ${JSON.stringify(c)}\n\n`)
      .join("")
      .concat("data: [DONE]\n\n");
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return new Response(sse);
    }) as typeof fetch;
    const seen: string[] = [];
    const on = (chunk: { type: string }) => void seen.push(chunk.type);
    const api = makeApi(fetchFn, "/api", { token: () => "tok", expired: () => {} });
    await api.startChat("p1", "plan", on);
    await api.sendChatMessage("t 1", { id: "m1", content: "more" }, on);
    const once = ["data-chat", "start", "text-start", "text-delta", "text-end", "finish"];
    expect(seen).toEqual([...once, ...once]);
    expect(calls.map(([url, init]) => [url, init?.body])).toEqual([
      ["/api/me/chats", JSON.stringify({ projectId: "p1", content: "plan" })],
      ["/api/me/chats/t%201/messages", JSON.stringify({ id: "m1", content: "more" })],
    ]);
    expect(calls[0]![1]).toMatchObject({
      method: "POST",
      headers: { accept: "text/event-stream", authorization: "Bearer tok" },
    });
    const anonymous = makeApi(fetchFn, "/api", { token: () => null, expired: () => {} });
    await anonymous.startChat("p1", "plan", on);
    expect(calls.at(-1)![1]!.headers).not.toHaveProperty("authorization");
  });

  it("fails a chat send the Coordinator refuses, and ends the session on a 401", async () => {
    let expired = 0;
    const answering = (status: number, body: string) =>
      makeApi((async () => new Response(body, { status })) as unknown as typeof fetch, "/api", {
        token: () => "tok",
        expired: () => void expired++,
      });
    const on = () => {};
    await expect(
      answering(404, JSON.stringify({ error: "TicketNotFound" })).sendChatMessage(
        "t1",
        { id: "m1", content: "x" },
        on,
      ),
    ).rejects.toMatchObject({ status: 404, code: "TicketNotFound" });
    await expect(answering(401, "not json").startChat("p1", "x", on)).rejects.toMatchObject({
      status: 401,
    });
    expect(expired).toBe(1);
  });

  it("reads and changes the signed-in person's mailbox", async () => {
    const mailbox = {
      available: true,
      enabled: true,
      label: "all",
      needsReconnect: false,
      lastSyncAt: null,
      createTasks: false,
      projects: [{ id: "p1", name: "Acme" }],
      unassigned: [],
    };
    const connection = { url: "https://c.example/mcp", clientId: "client-1" };
    const mcp = respond(200, connection);
    expect(await mcp.api.myMcp()).toEqual(connection);
    expect(mcp.calls).toEqual(["/api/me/mcp"]);
    const read = respond(200, mailbox);
    expect(await read.api.myEmail()).toEqual(mailbox);
    expect(read.calls).toEqual(["/api/me/email"]);
    const toggled = respond(200, mailbox);
    expect(await toggled.api.setEmailEnabled(true)).toEqual(mailbox);
    expect(toggled.calls).toEqual(["/api/me/email/enabled"]);
    const labelled = respond(200, mailbox);
    await labelled.api.setEmailEnabled(true, "Label_1");
    expect(labelled.calls).toEqual(["/api/me/email/enabled"]);
    const opted = respond(200, { ...mailbox, createTasks: true });
    expect(await opted.api.setEmailEnabled(true, undefined, true)).toMatchObject({
      createTasks: true,
    });
    const labels = respond(200, [{ id: "Label_1", name: "Clients" }]);
    expect(await labels.api.myEmailLabels()).toEqual([{ id: "Label_1", name: "Clients" }]);
    expect(labels.calls).toEqual(["/api/me/email/labels"]);
    const assigned = respond(200, { saved: 2 });
    expect(await assigned.api.assignEmail("e 1", "p1")).toEqual({ saved: 2 });
    expect(assigned.calls).toEqual(["/api/me/email/e%201/assign"]);
  });

  it("picks the API base from the Coordinator URL, else /api", () => {
    expect(apiBase(undefined)).toBe("/api");
    expect(apiBase("")).toBe("/api");
    expect(apiBase("https://coord.example.com/")).toBe("https://coord.example.com");
  });

  it("calls the Coordinator directly when given a base URL", async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => {
      calls.push(url);
      return Response.json([]);
    }) as unknown as typeof fetch;
    await makeApi(fetchFn, "https://coord.example.com").projects();
    expect(calls).toEqual(["https://coord.example.com/projects"]);
  });

  it("uses the global fetch by default", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => Response.json([])) as unknown as typeof fetch;
    try {
      expect(await makeApi().projects()).toEqual([]);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("encodes ids into paths for every resource", async () => {
    const { api, calls } = respond(500, { error: "Boom" });
    const all = [
      api.project("a/b"),
      api.tickets("a/b"),
      api.memory("a/b"),
      api.projectAudit("a/b"),
      api.projectAudit("a/b", { kind: "ticket", before: "12" }),
      api.audit(),
      api.audit({ kind: "worker", projectId: "a/b" }),
      api.members(),
      api.ticket("t 1"),
      api.ticketAttachments("t 1"),
      api.ticketRuns("t 1"),
      api.ticketRun("t 1", "r/1"),
      api.ticketRun("t 1", "r/1", 3),
      api.stopRun("t 1", "r/1"),
      api.continueTicket("t 1"),
      api.workers(),
      api.worker("w/1"),
      api.workerAudit("w/1"),
      api.workerAudit("w/1", { kind: "ticket" }),
      api.knowledgePages("a/b"),
      api.knowledgePage("a/b", "x y"),
      api.saveKnowledgePage("a/b", "x y", { title: "T", summary: "", body: "" }),
      api.knowledgeChanges("a/b"),
      api.knowledgeChanges("a/b", "proposed"),
      api.decideKnowledgeChange("a/b", "c/1", "accept"),
      api.knowledgeLog("a/b"),
    ];
    await Promise.allSettled(all);
    expect(calls).toEqual([
      "/api/projects/a%2Fb",
      "/api/projects/a%2Fb/tickets",
      "/api/projects/a%2Fb/memory",
      "/api/projects/a%2Fb/audit",
      "/api/projects/a%2Fb/audit?kind=ticket&before=12",
      "/api/audit",
      "/api/audit?kind=worker&projectId=a%2Fb",
      "/api/members",
      "/api/tickets/t%201",
      "/api/tickets/t%201/attachments",
      "/api/tickets/t%201/runs",
      "/api/tickets/t%201/runs/r%2F1",
      "/api/tickets/t%201/runs/r%2F1?from=3",
      "/api/tickets/t%201/runs/r%2F1/stop",
      "/api/tickets/t%201/continue",
      "/api/workers",
      "/api/workers/w%2F1",
      "/api/workers/w%2F1/audit",
      "/api/workers/w%2F1/audit?kind=ticket",
      "/api/projects/a%2Fb/knowledge/pages",
      "/api/projects/a%2Fb/knowledge/pages/x%20y",
      "/api/projects/a%2Fb/knowledge/pages/x%20y",
      "/api/projects/a%2Fb/knowledge/changes",
      "/api/projects/a%2Fb/knowledge/changes?status=proposed",
      "/api/projects/a%2Fb/knowledge/changes/c%2F1/accept",
      "/api/projects/a%2Fb/knowledge/log",
    ]);
  });

  it("POSTs a new project and reads what was created, channel failure included", async () => {
    const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
    const created = { project, source: null, channelError: "Missing Permissions" };
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push({ url, init });
      return Response.json(created, { status: 201 });
    }) as typeof fetch;
    const input = { name: "Acme", customInstructions: "", createChannel: true };
    expect(await makeApi(fetchFn).createProject(input)).toEqual(created);
    expect(seen.map((s) => [s.url, s.init?.method])).toEqual([["/api/projects", "POST"]]);
    expect(JSON.parse(String(seen[0]?.init?.body))).toEqual(input);
  });

  it("PATCHes project settings and POSTs sources as JSON", async () => {
    const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
    const source = {
      id: "s1",
      projectId: "p1",
      type: "github_repo",
      externalId: "acme/web",
      name: "acme/web",
      alias: "web",
      description: null,
      direction: "both",
      isDefaultResponse: false,
      config: null,
      status: "active",
      connectedBy: null,
      createdAt: T,
      updatedAt: T,
    };
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push({ url, init });
      if (url.endsWith("/rename")) {
        return Response.json({
          project,
          channelRenamed: true,
          channelName: "beta",
          channelError: null,
        });
      }
      const isProject = init?.method === "PATCH" && !url.includes("/sources/");
      return Response.json(isProject ? project : source, { status: 200 });
    }) as typeof fetch;
    const api = makeApi(fetchFn);
    await api.updateProject("p1", { name: "Acme" });
    await api.addSource("p1", {
      type: "github_repo",
      externalId: "acme/web",
      name: "acme/web",
      alias: "web",
    });
    await api.updateSource("p1", "s1", { description: "the marketing site" });
    expect((await api.renameProject("p1", { name: "Beta", renameChannel: true })).channelName).toBe(
      "beta",
    );
    expect(await api.removeSource("p1", "s1")).toEqual(source);
    expect(seen.map((s) => [s.url, s.init?.method])).toEqual([
      ["/api/projects/p1", "PATCH"],
      ["/api/projects/p1/sources", "POST"],
      ["/api/projects/p1/sources/s1", "PATCH"],
      ["/api/projects/p1/rename", "POST"],
      ["/api/projects/p1/sources/s1", "DELETE"],
    ]);
    expect(seen[4]?.init?.body).toBeUndefined();
    expect(seen[4]?.init?.headers).not.toHaveProperty("content-type");
    expect(JSON.parse(String(seen[2]?.init?.body))).toEqual({ description: "the marketing site" });
    expect(JSON.parse(String(seen[0]?.init?.body))).toEqual({ name: "Acme" });
  });

  it("reads, adds, reconnects, removes and assigns shared accounts", async () => {
    const account = {
      id: "sa/1",
      provider: "github",
      label: "Ops bot",
      identity: "ops-bot",
      connected: true,
      createdAt: T,
    };
    const seen: Array<{ url: string; method: string | undefined; body: unknown }> = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push({ url, method: init?.method, body: init?.body && JSON.parse(String(init.body)) });
      if (!init?.method) {
        return Response.json({ accounts: [account], assignments: [] });
      }
      if (init.method === "DELETE") return Response.json({ removed: true });
      if (url.endsWith("/assignments")) return Response.json({ ok: true });
      return Response.json({ account, connectUrl: "http://coordinator/connect/tok" });
    }) as typeof fetch;
    const api = makeApi(fetchFn);
    expect(await api.sharedAccounts()).toEqual({ accounts: [account], assignments: [] });
    expect((await api.addSharedAccount({ provider: "github", label: "Ops bot" })).connectUrl).toBe(
      "http://coordinator/connect/tok",
    );
    await api.reconnectSharedAccount("sa/1");
    expect(await api.removeSharedAccount("sa/1")).toEqual({ removed: true });
    const assignment = {
      channelType: "discord",
      personId: "u1",
      provider: "github",
      sharedAccountId: null,
    } as const;
    expect(await api.assignSharedAccount(assignment)).toEqual({ ok: true });
    expect(seen).toEqual([
      { url: "/api/shared-accounts", method: undefined, body: undefined },
      {
        url: "/api/shared-accounts",
        method: "POST",
        body: { provider: "github", label: "Ops bot" },
      },
      { url: "/api/shared-accounts/sa%2F1/connect", method: "POST", body: undefined },
      { url: "/api/shared-accounts/sa%2F1", method: "DELETE", body: undefined },
      { url: "/api/shared-accounts/assignments", method: "POST", body: assignment },
    ]);
  });

  it("POSTs a member's new role to their own path", async () => {
    const seen: Array<{ url: string; body: unknown }> = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init?.body)) });
      return Response.json({ role: "admin" });
    }) as typeof fetch;
    expect(await makeApi(fetchFn).setMemberRole("u/1", "admin")).toEqual({ role: "admin" });
    expect(seen).toEqual([{ url: "/api/members/u%2F1/role", body: { role: "admin" } }]);
  });

  it("POSTs the worker to assign a ticket to and decodes the ticket back", async () => {
    const ticket = {
      id: "t/1",
      projectId: "p1",
      status: "assigned",
      title: "x",
      intent: null,
      inputSummary: "x",
      priority: null,
      workerType: "local",
      workerId: "w2",
      requester: null,
      result: null,
      error: null,
      createdAt: T,
      assignedAt: T,
      startedAt: null,
      lastActivityAt: T,
      completedAt: null,
      updatedAt: T,
    };
    const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push({ url, init });
      return Response.json(ticket);
    }) as unknown as typeof fetch;
    expect(await makeApi(fetchFn).assignTicket("t/1", "w2")).toEqual(ticket);
    expect(seen.map((s) => [s.url, s.init?.method])).toEqual([
      ["/api/tickets/t%2F1/assign", "POST"],
    ]);
    expect(JSON.parse(String(seen[0]?.init?.body))).toEqual({ workerId: "w2" });
  });

  it("decodes worker status alongside the worker", async () => {
    const worker = {
      id: "w1",
      workerType: "local",
      ownerChannelType: null,
      ownerId: null,
      registered: false,
      name: null,
      currentTicketId: null,
      lastSeenAt: T,
      createdAt: T,
      status: "online",
    };
    const { api } = respond(200, [worker]);
    expect(await api.workers()).toEqual([worker]);
    const detail = respond(200, { worker, tickets: [] });
    expect(await detail.api.worker("w1")).toEqual({ worker, tickets: [] });
  });

  it("reads the activity feed, passing the previous read's time as since", async () => {
    const feed = { now: T, tickets: [], events: [], workers: [] };
    const { api, calls } = respond(200, feed);
    expect(await api.activity(null)).toEqual(feed);
    await api.activity(T);
    expect(calls).toEqual(["/api/activity", `/api/activity?since=${encodeURIComponent(T)}`]);
  });

  it("surfaces the Coordinator's tagged error", async () => {
    const { api } = respond(404, { error: "ProjectNotFound" });
    await expect(api.project("nope")).rejects.toEqual(new ApiError(404, "ProjectNotFound"));
  });

  it("falls back to the status text when the error body is not the Coordinator's", async () => {
    const { api } = respond(500, "<html>oops</html>", "Internal Server Error");
    await expect(api.projects()).rejects.toMatchObject({ code: "Internal Server Error" });
  });

  it("reads a bare gateway error as the Coordinator being unreachable", async () => {
    const { api } = respond(502, "", "Bad Gateway");
    await expect(api.projects()).rejects.toMatchObject({ status: 502, code: "Unreachable" });
  });

  it("keeps the Coordinator's own 502 tag", async () => {
    const { api } = respond(502, { error: "AgentRuntimeError" });
    await expect(api.projects()).rejects.toMatchObject({ code: "AgentRuntimeError" });
  });

  it("rejects a response that drifted from the contract", async () => {
    const { api } = respond(200, [{ ...project, status: "bogus" }]);
    await expect(api.projects()).rejects.toThrow();
  });
});

describe("session", () => {
  const recording = (status: number, body: unknown = []) => {
    const headers: Array<string | null> = [];
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      headers.push(new Headers(init?.headers).get("authorization"));
      return Response.json(body, { status });
    }) as unknown as typeof fetch;
    return { fetchFn, headers };
  };

  it("sends the session token as a Bearer header, and none without one", async () => {
    const { fetchFn, headers } = recording(200);
    const expired = vi.fn();
    await makeApi(fetchFn, "/api", { token: () => "tok-1", expired }).projects();
    await makeApi(fetchFn, "/api", { token: () => null, expired }).projects();
    expect(headers).toEqual(["Bearer tok-1", null]);
    expect(expired).not.toHaveBeenCalled();
  });

  it("reports a 401 as an ended session and still fails the call", async () => {
    const { fetchFn } = recording(401, { error: "Unauthorized" });
    const expired = vi.fn();
    const api = makeApi(fetchFn, "/api", { token: () => "stale", expired });
    await expect(api.workers()).rejects.toEqual(new ApiError(401, "Unauthorized"));
    expect(expired).toHaveBeenCalledOnce();
  });

  it("does not end the session on a 403 or other errors", async () => {
    const expired = vi.fn();
    for (const status of [403, 500]) {
      const { fetchFn } = recording(status, { error: "Nope" });
      await makeApi(fetchFn, "/api", { token: () => "t", expired })
        .projects()
        .catch(() => undefined);
    }
    expect(expired).not.toHaveBeenCalled();
  });
});

describe("describeError", () => {
  const unreachable = "Can't reach the Coordinator. Is it running?";

  it.each([
    [new TypeError("Failed to fetch"), unreachable],
    [new ApiError(502, "Unreachable"), unreachable],
    [new ApiError(401, "Unauthorized"), "Your session ended. Sign in again."],
    [new ApiError(403, "Forbidden"), "This account isn't allowed to use the dashboard."],
    [new ApiError(404, "TicketNotFound"), "Not found."],
    [new ApiError(501, "x"), "The Coordinator isn't set up for that yet."],
    [new ApiError(409, "SourceAlreadyLinked"), "That source is already linked to a project."],
    [new ApiError(409, "TaskTypeNameTaken"), "A task type with that name already exists."],
    [new ApiError(400, "InvalidTaskType"), 'Use a name of 1 to 60 characters, other than "none".'],
    [
      new ApiError(400, "InvalidSkillSource"),
      "Use owner/repo, or a skills.sh or github.com link to a repo.",
    ],
    [
      new ApiError(502, "SkillFetchFailed"),
      "Couldn't read that from GitHub (not found, too large, or rate limited).",
    ],
    [
      new ApiError(409, "KbConflict"),
      "A page changed since you opened it. Reload to see the newer version.",
    ],
    [new ApiError(409, "KbChangeNotPending"), "That change was already decided."],
    [new ApiError(400, "SchemaError"), "The Coordinator rejected that input."],
    [new ApiError(502, "AgentRuntimeError"), "Coordinator returned 502 (AgentRuntimeError)."],
  ])("%s → %s", (error, message) => {
    expect(describeError(error)).toBe(message);
  });

  it("reports contract drift as an unexpected response, not as unreachable", async () => {
    const { api } = respond(200, [{ ...project, status: "bogus" }]);
    const error = await api.projects().catch((e: Error) => e);
    expect(describeError(error as Error)).toMatch(/^Unexpected response from the Coordinator: /);
  });
});

describe("task type calls", () => {
  const T = "2026-11-04T00:00:00.000Z";
  const set = {
    id: "s1",
    name: "dev",
    description: "",
    instructions: "",
    createdAt: T,
    updatedAt: T,
  };
  const skill = {
    id: "k1",
    taskTypeId: "s1",
    source: "acme/skills",
    slug: "tdd",
    name: "tdd",
    description: "",
    path: "skills/tdd",
    sha: "t1",
    archiveKey: "skills/s1/k1/t1.zip",
    fileCount: 1,
    bytes: 3,
    fetchedAt: T,
    fetchedBy: null,
  };

  it("calls each route with its method and body", async () => {
    const seen: Array<{ url: string; method?: string; body?: unknown }> = [];
    const answers: Record<string, unknown> = {
      "GET /api/task-types": { sets: [{ set, skills: [skill] }] },
      "POST /api/task-types": set,
      "PATCH /api/task-types/s1": set,
      "DELETE /api/task-types/s1": { deleted: true },
      "POST /api/task-types/browse": { source: "acme/skills", skills: [] },
      "POST /api/task-types/s1/skills": { skills: [skill] },
      "DELETE /api/task-types/s1/skills/k1": { deleted: true },
      "GET /api/task-types/s1/updates": {
        statuses: [{ skillId: "k1", state: "current", latestSha: "t1" }],
      },
      "POST /api/task-types/s1/update": { skills: [] },
    };
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      seen.push({ url, method, body: init?.body && JSON.parse(String(init.body)) });
      return Response.json(answers[`${method} ${url}`]);
    }) as typeof fetch;
    const api = makeApi(fetchFn);
    expect((await api.taskTypes()).sets).toHaveLength(1);
    await api.createTaskType({ name: "dev", description: "" });
    await api.updateTaskType("s1", { name: "dev" });
    expect(await api.deleteTaskType("s1")).toEqual({ deleted: true });
    await api.browseSkills("acme/skills");
    await api.addSkills("s1", { source: "acme/skills", slugs: ["tdd"] });
    await api.removeSkill("s1", "k1");
    expect((await api.skillUpdates("s1")).statuses[0]!.state).toBe("current");
    await api.updateSkills("s1");
    await api.updateSkills("s1", ["k1"]);
    expect(seen.map((s) => s.body)).toEqual([
      undefined,
      { name: "dev", description: "" },
      { name: "dev" },
      undefined,
      { source: "acme/skills" },
      { source: "acme/skills", slugs: ["tdd"] },
      undefined,
      undefined,
      {},
      { skillIds: ["k1"] },
    ]);
  });
});
