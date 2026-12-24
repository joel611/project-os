import { makeTestLayer } from "@project-os/testing";
import { Layer, ManagedRuntime } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { type Access, type Caller, ROUTE_POLICY } from "./access.ts";
import { type AppDeps, createApp, parseOrigins } from "./app.ts";
import type { McpRuntime } from "./mcp/server.ts";

const web = "https://dash.example.com";
const ADA = { channelType: "discord", id: "u-ada", name: "Ada" } as const;

const access: Access = {
  caller: async (request): Promise<Caller> => {
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
    if (token === "svc") return { kind: "service" };
    if (token === "op") return { kind: "user", userId: "u-op", name: "Op", role: "admin" };
    if (token === "bo") return { kind: "user", userId: "u-bo", name: "Bo", role: "member" };
    if (token === "ada") return { kind: "member", userId: "u-ada", person: ADA };
    if (token === "eve") return { kind: "outsider" };
    return { kind: "anonymous" };
  },
  personOf: async (caller) => (caller.kind === "member" ? caller.person : undefined),
};

const disposers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  await Promise.all(disposers.splice(0).map((d) => d()));
});

const fullApp = (extra: Partial<AppDeps> = {}) => {
  const runtime = ManagedRuntime.make(makeTestLayer().layer);
  disposers.push(() => runtime.dispose());
  return createApp(
    {},
    {
      access,
      http: { run: (effect) => runtime.runPromise(effect), orgId: "o1" },
      mcp: runtime as unknown as McpRuntime,
      auth: { handler: async () => Response.json({ ok: true }) },
      connect: {
        describeLink: async () => null,
        startLink: async () => null,
        finishDiscordCheck: async () => ({ kind: "expired" }),
      },
      credentialProxy: {},
      ...extra,
    },
  );
};

const call = (
  app: { handle: (r: Request) => Promise<Response> },
  path: string,
  init: { method?: string; token?: string; body?: unknown; origin?: string } = {},
) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(init.token && { authorization: `Bearer ${init.token}` }),
        ...(init.origin && { origin: init.origin }),
        ...(init.body !== undefined && { "content-type": "application/json" }),
      },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
    }),
  );

describe("coordinator app", () => {
  it("serves GET /health to anyone", async () => {
    const res = await createApp({}, { access }).handle(new Request("http://localhost/health"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", service: "coordinator" });
  });

  it("mounts /mcp with the experimental skills flag on and still refuses no token", async () => {
    const res = await call(fullApp({ experimentalMcpSkills: true }), "/mcp", { method: "POST" });
    expect(res.status).toBe(401);
  });

  describe("access", () => {
    it("names a policy for every route it mounts", () => {
      const routes = fullApp().routes.map((r: { method: string; path: string }) => {
        return `${r.method} ${r.path}`;
      });
      expect(routes.length).toBeGreaterThan(20);
      expect(routes.filter((route: string) => !(route in ROUTE_POLICY))).toEqual([]);
    });

    it("lets a member read only who they are, their tickets and a ticket", async () => {
      const app = fullApp();
      expect((await call(app, "/projects", { token: "ada" })).status).toBe(403);
      expect((await call(app, "/workers", { token: "ada" })).status).toBe(403);
      expect((await call(app, "/activity", { token: "ada" })).status).toBe(403);
      const assign = { method: "POST", token: "ada", body: { workerId: "w1" } };
      expect((await call(app, "/tickets/t1/assign", assign)).status).toBe(403);
      const me = await call(app, "/me", { token: "ada" });
      expect(await me.json()).toEqual({
        role: "member",
        permissions: { ticket: ["read-own"] },
        name: "Ada",
        person: { channelType: "discord", id: "u-ada", name: "Ada" },
      });
      const mine = await call(app, "/me/tickets", { token: "ada" });
      expect(await mine.json()).toEqual({ tickets: [], projects: [] });
      // Someone else's ticket and a missing one look the same.
      expect((await call(app, "/tickets/nope", { token: "ada" })).status).toBe(404);
      expect((await call(app, "/me", { token: "eve" })).status).toBe(403);
      expect((await call(app, "/me", {})).status).toBe(401);
      const op = await call(app, "/me", { token: "op" });
      expect(await op.json()).toMatchObject({ role: "admin", name: "Op", person: null });
    });

    it("names a member by id when the channel gave no name, and an operator's linked person", async () => {
      const app = fullApp({
        access: {
          caller: async (request) =>
            request.headers.get("authorization") === "Bearer op"
              ? { kind: "user", userId: "u-op", name: "Op", role: "admin" }
              : { kind: "member", userId: "u-x", person: { channelType: "discord", id: "42" } },
          personOf: async (caller) =>
            caller.kind === "member" ? caller.person : { channelType: "discord", id: "7" },
        },
      });
      expect(await (await call(app, "/me", { token: "x" })).json()).toEqual({
        role: "member",
        permissions: { ticket: ["read-own"] },
        name: "42",
        person: { channelType: "discord", id: "42", name: null },
      });
      expect(await (await call(app, "/me", { token: "op" })).json()).toMatchObject({
        role: "admin",
        name: "Op",
        person: { id: "7", name: null },
      });
    });

    it("lets a member switch on and read their own mailbox, and nobody else's", async () => {
      const off = fullApp();
      expect(await (await call(off, "/me/email", { token: "ada" })).json()).toMatchObject({
        available: false,
        enabled: false,
      });
      const refused = await call(off, "/me/email/enabled", {
        method: "POST",
        token: "ada",
        body: { enabled: true, label: "all" },
      });
      expect(refused.status).toBe(501);

      const app = fullApp({ emailDigest: true });
      const bad = await call(app, "/me/email/enabled", {
        method: "POST",
        token: "ada",
        body: { enabled: "yes" },
      });
      expect(bad.status).toBe(400);
      // Switching on needs a label: all mail, or one.
      const noLabel = await call(app, "/me/email/enabled", {
        method: "POST",
        token: "ada",
        body: { enabled: true },
      });
      expect(noLabel.status).toBe(400);
      const on = await call(app, "/me/email/enabled", {
        method: "POST",
        token: "ada",
        body: { enabled: true, label: "all" },
      });
      expect(on.status).toBe(200);
      expect(await on.json()).toMatchObject({ available: true, enabled: true });

      expect((await call(app, "/me/email/labels", { token: "ada" })).status).toBe(200);
      expect((await call(off, "/me/email/labels", { token: "ada" })).status).toBe(501);
      expect((await call(app, "/me/email/labels", { token: "op" })).status).toBe(403);

      const assign = (token: string, body: unknown, on = app) =>
        call(on, "/me/email/messages/e1/assign", { method: "POST", token, body });
      // Her mailbox is empty: there is no such email to file or open.
      expect((await assign("ada", { projectId: "p1" })).status).toBe(404);
      expect((await assign("ada", { projectId: 5 })).status).toBe(400);
      expect((await assign("ada", { projectId: "p1" }, off)).status).toBe(501);
      for (const path of ["/me/email/messages", "/me/email/messages/e1"]) {
        expect((await call(app, path, { token: "ada" })).status).toBe(
          path.endsWith("s") ? 200 : 404,
        );
        expect((await call(off, path, { token: "ada" })).status).toBe(501);
        expect((await call(app, path, { token: "op" })).status).toBe(403);
      }
      // An operator with no channel identity has no mailbox to switch on or file from.
      expect(await (await call(app, "/me/email", { token: "op" })).json()).toMatchObject({
        available: false,
      });
      const noPerson = await call(app, "/me/email/enabled", {
        method: "POST",
        token: "op",
        body: { enabled: true, label: "all" },
      });
      expect(noPerson.status).toBe(403);
      expect((await assign("op", { projectId: "p1" })).status).toBe(403);
      expect((await call(app, "/me/email", { token: "eve" })).status).toBe(403);
    });

    it("lets only an allowed operator read the dashboard API", async () => {
      const app = fullApp();
      expect((await call(app, "/projects")).status).toBe(401);
      expect(await (await call(app, "/projects")).json()).toEqual({ error: "Unauthorized" });
      expect((await call(app, "/projects", { token: "nope" })).status).toBe(401);
      expect((await call(app, "/projects", { token: "eve" })).status).toBe(403);
      expect((await call(app, "/projects", { token: "svc" })).status).toBe(403);
      const ok = await call(app, "/projects", { token: "op" });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual([]);
    });

    it("lets an operator with the member role create Projects and add sources, not change them", async () => {
      const app = fullApp();
      const me = await call(app, "/me", { token: "bo" });
      expect(await me.json()).toMatchObject({
        role: "member",
        permissions: { ticket: ["read-own"], project: ["read", "create"], source: ["create"] },
      });
      const created = await call(app, "/projects", {
        method: "POST",
        token: "bo",
        body: { name: "Acme" },
      });
      expect(created.status).toBe(201);
      const { project } = (await created.json()) as { project: { id: string } };
      expect((await call(app, "/projects", { token: "bo" })).status).toBe(200);
      expect((await call(app, `/projects/${project.id}`, { token: "bo" })).status).toBe(200);
      const source = await call(app, `/projects/${project.id}/sources`, {
        method: "POST",
        token: "bo",
        body: { type: "github_repo", externalId: "acme/web", name: "acme/web", alias: "web" },
      });
      expect(source.status).toBe(201);
      const { id: sourceId } = (await source.json()) as { id: string };

      const patch = { method: "PATCH", token: "bo", body: { name: "Acme 2" } };
      expect((await call(app, `/projects/${project.id}`, patch)).status).toBe(403);
      const rename = {
        method: "POST",
        token: "bo",
        body: { name: "Acme 2", renameChannel: false },
      };
      expect((await call(app, `/projects/${project.id}/rename`, rename)).status).toBe(403);
      const sourcePath = `/projects/${project.id}/sources/${sourceId}`;
      const edit = { method: "PATCH", token: "bo", body: { alias: "site" } };
      expect((await call(app, sourcePath, edit)).status).toBe(403);
      expect((await call(app, sourcePath, { method: "DELETE", token: "bo" })).status).toBe(403);
      expect((await call(app, `/projects/${project.id}/tickets`, { token: "bo" })).status).toBe(
        403,
      );

      // A channel member acts with the member role but is no Operator: still only their tickets.
      expect((await call(app, "/projects", { token: "ada" })).status).toBe(403);
      const refused = { method: "POST", token: "ada", body: { name: "Globex" } };
      expect((await call(app, "/projects", refused)).status).toBe(403);
    });

    it("lets only an allowed operator remove a project source", async () => {
      const app = fullApp();
      const path = "/projects/p1/sources/s1";
      expect((await call(app, path, { method: "DELETE" })).status).toBe(401);
      expect((await call(app, path, { method: "DELETE", token: "eve" })).status).toBe(403);
      expect((await call(app, path, { method: "DELETE", token: "svc" })).status).toBe(403);
      expect((await call(app, path, { method: "DELETE", token: "op" })).status).toBe(404);
    });

    it("takes messages, commands and prompt answers only from a Channel Adapter", async () => {
      const app = fullApp();
      for (const path of ["/inbound", "/commands", "/prompts/answer"]) {
        expect((await call(app, path, { method: "POST", body: {} })).status).toBe(401);
        expect((await call(app, path, { method: "POST", body: {}, token: "op" })).status).toBe(403);
        const svc = await call(app, path, { method: "POST", body: {}, token: "svc" });
        expect(svc.status).toBe(400);
      }
    });

    it("says a connect link is used up when starting the provider flow fails", async () => {
      const app = fullApp({
        connect: {
          describeLink: async () => null,
          startLink: async () => {
            throw new Error("provider down");
          },
          finishDiscordCheck: async () => ({ kind: "expired" }),
        },
      });
      const res = await call(app, "/connect/abc", { method: "POST" });
      expect(res.status).toBe(502);
      expect(await res.text()).toContain("Run /connect again");
    });

    it("keeps sign-in, connect links and device registration open", async () => {
      const app = fullApp();
      expect(
        (await call(app, "/api/auth/sign-in/email", { method: "POST", body: {} })).status,
      ).toBe(200);
      expect((await call(app, "/connect/abc")).status).toBe(410);
      expect((await call(app, "/connect/abc", { method: "POST" })).status).toBe(410);
      expect((await call(app, "/connect/discord/callback?state=s&code=c")).status).toBe(410);
      const register = await call(app, "/workers/register", { method: "POST", body: {} });
      expect(register.status).toBe(400);
    });
  });

  describe("CORS", () => {
    it("sends no CORS headers unless origins are configured", async () => {
      for (const corsOrigins of [undefined, []]) {
        const app = createApp({}, { access, ...(corsOrigins && { corsOrigins }) });
        const res = await call(app, "/health", { origin: web });
        expect(res.headers.get("access-control-allow-origin")).toBeNull();
      }
    });

    it("allows a listed origin and not another", async () => {
      const app = createApp({}, { access, corsOrigins: [web] });
      const ok = await call(app, "/health", { origin: web });
      expect(ok.headers.get("access-control-allow-origin")).toBe(web);
      expect(ok.headers.get("access-control-allow-credentials")).toBeNull();
      const other = await call(app, "/health", { origin: "https://evil.example" });
      expect(other.headers.get("access-control-allow-origin")).not.toBe("https://evil.example");
    });

    it("answers a preflight for authorized JSON writes", async () => {
      const app = fullApp({ corsOrigins: [web] });
      const res = await app.handle(
        new Request("http://localhost/projects/p1", {
          method: "OPTIONS",
          headers: {
            origin: web,
            "access-control-request-method": "PATCH",
            "access-control-request-headers": "authorization, content-type",
          },
        }),
      );
      expect(res.status).toBe(204);
      expect(res.headers.get("access-control-allow-origin")).toBe(web);
      expect(res.headers.get("access-control-allow-methods")).toContain("PATCH");
      expect(res.headers.get("access-control-allow-methods")).toContain("DELETE");
      expect(res.headers.get("access-control-allow-headers")).toContain("authorization");
    });

    it("lets the dashboard read a 401 and the sign-in token header", async () => {
      const app = fullApp({ corsOrigins: [web] });
      const denied = await call(app, "/projects", { origin: web });
      expect(denied.status).toBe(401);
      expect(denied.headers.get("access-control-allow-origin")).toBe(web);
      const signIn = await call(app, "/api/auth/sign-in/email", {
        method: "POST",
        body: {},
        origin: web,
      });
      expect(signIn.headers.get("access-control-expose-headers")).toContain("set-auth-token");
    });

    it("parses WEB_ORIGIN", () => {
      expect(parseOrigins(undefined)).toEqual([]);
      expect(parseOrigins(" https://a.dev/ , https://b.dev ,,")).toEqual([
        "https://a.dev",
        "https://b.dev",
      ]);
    });
  });

  it("mounts /mcp only when given an MCP runtime", async () => {
    const req = () => new Request("http://localhost/mcp", { method: "DELETE" });
    expect((await createApp({}, { access }).handle(req())).status).toBe(404);
    const runtime = ManagedRuntime.make(Layer.empty) as McpRuntime;
    const res = await createApp({}, { access, mcp: runtime }).handle(req());
    expect(res.status).not.toBe(404);
    await runtime.dispose();
  });
});
