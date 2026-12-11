import { Database } from "bun:sqlite";
import { schema } from "@project-os/db-sqlite";
import { migrationsFolder } from "@project-os/db-sqlite/migrations-folder";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import type { AuthConfig } from "./auth.ts";
import { authOf } from "./test-auth.ts";

const BASE = "http://localhost:8080";
const REDIRECT = "http://127.0.0.1:9999/cb";
const admin = { email: "ops@example.com", password: "correct horse battery" };
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

const setup = (config: Partial<AuthConfig> = { mcpOAuth: "dcr" }) => {
  const db = drizzle({ client: new Database(":memory:") });
  migrate(db, { migrationsFolder });
  const auth = authOf({
    baseURL: BASE,
    secret: "unit-test-secret-unit-test-secret",
    db,
    admin,
    ...config,
  });
  const send = (path: string, init: RequestInit = {}) =>
    auth.handler(new Request(`${BASE}${path}`, { redirect: "manual", ...init }));
  return { auth, db, send };
};

const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", origin: BASE, ...headers },
  body: JSON.stringify(body),
});

/** A DCR client, a password session, and the signed query the consent page is sent. */
const toConsent = async (ctx: ReturnType<typeof setup>) => {
  const client = (await (
    await ctx.send(
      "/api/auth/oauth2/register",
      json({
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
        client_name: "My agent",
        application_type: "native",
      }),
    )
  ).json()) as { client_id: string };
  const signIn = await ctx.send("/api/auth/sign-in/email", json(admin));
  const cookie = signIn.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    scope: "openid",
    state: "s1",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: `${BASE}/mcp`,
  });
  const authorized = await ctx.send(`/api/auth/oauth2/authorize?${query}`, { headers: { cookie } });
  const signed = new URL(authorized.headers.get("location")!).search.slice(1);
  return {
    client,
    cookie,
    signed,
    request: new Request(`${BASE}/oauth/consent`, { headers: { cookie } }),
  };
};

describe("MCP OAuth", () => {
  it("is off unless MCP_OAUTH and a base URL are set", () => {
    expect(setup({}).auth.mcpOAuth).toBeUndefined();
    expect(setup({ mcpOAuth: "dcr" }).auth.mcpOAuth).toBeDefined();
    const noBase = authOf({
      secret: "unit-test-secret-unit-test-secret",
      db: drizzle({ client: new Database(":memory:") }),
      mcpOAuth: "dcr",
    });
    expect(noBase.mcpOAuth).toBeUndefined();
  });

  it("registers clients the way MCP_OAUTH says", async () => {
    const dcr = await (
      await setup({ mcpOAuth: "dcr" }).send("/.well-known/oauth-authorization-server/api/auth")
    ).json();
    expect(dcr).toMatchObject({ registration_endpoint: `${BASE}/api/auth/oauth2/register` });
    const cimd = (await (
      await setup({ mcpOAuth: "cimd" }).send("/.well-known/oauth-authorization-server/api/auth")
    ).json()) as Record<string, unknown>;
    expect(cimd.registration_endpoint).toBeUndefined();
    expect(cimd.client_id_metadata_document_supported).toBe(true);
  });

  it("points a refused client at the protected resource's metadata, which names this server", async () => {
    const ctx = setup();
    expect(ctx.auth.mcpOAuth!.resourceMetadataUrl).toBe(
      `${BASE}/.well-known/oauth-protected-resource/mcp`,
    );
    expect(ctx.auth.mcpOAuth!.origin).toBe(BASE);
    const metadata = await (await ctx.send("/.well-known/oauth-protected-resource/mcp")).json();
    expect(metadata).toMatchObject({
      resource: `${BASE}/mcp`,
      authorization_servers: [`${BASE}/api/auth`],
    });
  });

  it("takes a person from sign-in through consent to a token that names them", async () => {
    const ctx = setup();
    const mcp = ctx.auth.mcpOAuth!;
    const { client, signed, request } = await toConsent(ctx);
    expect(await mcp.hasSession(request)).toBe(true);
    expect(await mcp.hasSession(new Request(BASE))).toBe(false);
    expect(mcp.authorizeUrl("a=b")).toBe(`${BASE}/api/auth/oauth2/authorize?a=b`);
    expect(await mcp.clientName(client.client_id)).toBe("My agent");
    expect(await mcp.clientName("nobody")).toBe("nobody");

    const done = new URL(await mcp.consent(request, true, signed));
    expect(done.origin + done.pathname).toBe(REDIRECT);
    const token = (await (
      await ctx.send("/api/auth/oauth2/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: done.searchParams.get("code")!,
          redirect_uri: REDIRECT,
          client_id: client.client_id,
          code_verifier: VERIFIER,
          resource: `${BASE}/mcp`,
        }),
      })
    ).json()) as { access_token: string };

    expect(await mcp.user(token.access_token)).toMatchObject({
      email: "ops@example.com",
      role: "admin",
    });
    expect(await mcp.user(`${token.access_token}x`)).toBeUndefined();
    expect(await mcp.user("not-a-jwt")).toBeUndefined();

    // A token outlives nothing: once the person is gone it names nobody.
    ctx.db.delete(schema.oauthAccessToken).run();
    ctx.db.delete(schema.oauthConsent).run();
    ctx.db.delete(schema.session).run();
    ctx.db.delete(schema.account).where(eq(schema.account.providerId, "credential")).run();
    ctx.db.delete(schema.user).run();
    expect(await mcp.user(token.access_token)).toBeUndefined();
  });

  it("makes each person one OAuth client, which an agent on any loopback port can use", async () => {
    const ctx = setup();
    const mcp = ctx.auth.mcpOAuth!;
    const { request } = await toConsent(ctx);
    const user = ctx.db.select().from(schema.user).get()!;
    const mine = await mcp.connection(request, user.id, "Ada");
    expect(mine.url).toBe(`${BASE}/mcp`);
    expect(await mcp.connection(request, user.id, "Ada")).toEqual(mine);
    expect(await mcp.clientName(mine.clientId)).toBe("Ada's coding agent");
    expect(
      ctx.db
        .select()
        .from(schema.oauthClient)
        .where(eq(schema.oauthClient.clientId, mine.clientId))
        .get(),
    ).toMatchObject({ userId: user.id });
    // Nobody signed in can make one.
    await expect(mcp.connection(new Request(BASE), "u-other", "Eve")).rejects.toThrow();

    // The agent picks its own port: the client was registered without one.
    const query = new URLSearchParams({
      response_type: "code",
      client_id: mine.clientId,
      redirect_uri: "http://127.0.0.1:53682/callback",
      scope: "openid",
      state: "s",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      resource: `${BASE}/mcp`,
    });
    const res = await ctx.send(`/api/auth/oauth2/authorize?${query}`);
    expect(res.headers.get("location")).toContain("/oauth/login");
  });

  it("refuses a consent whose signed query is forged", async () => {
    const ctx = setup();
    const { request, signed } = await toConsent(ctx);
    await expect(
      ctx.auth.mcpOAuth!.consent(request, true, signed.replace(/sig=[^&]+/, "sig=forged")),
    ).rejects.toThrow();
  });
});
