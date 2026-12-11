import { createHash, randomBytes } from "node:crypto";
import { classifierReturning } from "@project-os/testing";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { browse } from "./browse.ts";
import { SERVICE_TOKEN, type Stack, startStack } from "./stack.ts";

// A developer's coding agent signs in to /mcp with OAuth: it finds the authorization server from
// the 401, registers, and sends the person's browser to authorize -> Coordinator /oauth/login ->
// fake Google -> back to authorize -> /oauth/consent -> the agent's redirect with a code, which
// it trades for an access token. The fake Google account is ada@example.com.

const ADA = "ada@example.com";
const REDIRECT = "http://127.0.0.1:9999/callback";

let stack: Stack;
afterEach(() => stack.stop());

const start = async (mcpOAuth: "cimd" | "dcr" | false = "dcr") => {
  stack = await startStack({
    classifier: classifierReturning("new_request"),
    connections: true,
    allowedEmails: [ADA],
    ...(mcpOAuth && { mcpOAuth }),
  });
  // Ada signs in to the dashboard once, so she exists. ADMIN_EMAILS makes her an admin, and an
  // admin may use project knowledge.
  await browse(`${stack.url}/sign-in/google`);
};

const json = async (url: string, init?: RequestInit) => (await fetch(url, init)).json() as any;

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

/** Registers like an MCP client would, from what the 401 says. */
const register = async () => {
  const challenge = await fetch(`${stack.url}/mcp`, { method: "POST" });
  const metadataUrl = /resource_metadata="([^"]+)"/.exec(
    challenge.headers.get("www-authenticate") ?? "",
  )?.[1];
  expect(challenge.status).toBe(401);
  expect(metadataUrl).toBeTruthy();
  const resource = await json(metadataUrl!);
  const [issuer] = resource.authorization_servers as string[];
  const server = await json(
    `${new URL(issuer!).origin}/.well-known/oauth-authorization-server${new URL(issuer!).pathname}`,
  );
  const client = await json(server.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "My coding agent",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      application_type: "native",
    }),
  });
  return { resource: resource.resource as string, server, clientId: client.client_id as string };
};

/** Plays the person's browser up to the consent page; returns it and a way to answer it. */
const authorize = async (
  reg: Pick<Awaited<ReturnType<typeof register>>, "server" | "resource" | "clientId">,
  challenge: string,
  redirect = REDIRECT,
) => {
  const url = new URL(reg.server.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: reg.clientId,
    redirect_uri: redirect,
    scope: "openid",
    state: "st",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: reg.resource,
  }).toString();
  const page = await browse(url.toString(), undefined, "GET", (u) => u.startsWith(redirect));
  const answer = async (decision: "approve" | "deny") => {
    const query = /name="query" value="([^"]*)"/.exec(page.body)?.[1]?.replaceAll("&#38;", "&");
    const res = await fetch(`${stack.url}/oauth/consent`, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie: page.cookie(stack.url),
        origin: stack.url,
      },
      body: new URLSearchParams({ query: query ?? "", decision }),
    });
    if (!res.headers.get("location")) throw new Error(`${res.status} ${await res.text()}`);
    return { res, redirect: new URL(res.headers.get("location")!) };
  };
  return { page, answer };
};

const exchange = (
  reg: Pick<Awaited<ReturnType<typeof register>>, "server" | "resource" | "clientId">,
  code: string,
  verifier: string,
  redirect = REDIRECT,
) =>
  json(reg.server.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirect,
      client_id: reg.clientId,
      code_verifier: verifier,
      resource: reg.resource,
    }),
  });

describe("MCP OAuth", () => {
  it("signs a developer's coding agent in, with only the knowledge tools", async () => {
    await start();
    const projectId = await stack.linkChannel("chan-1");
    const reg = await register();
    const { verifier, challenge } = pkce();

    const { page, answer } = await authorize(reg, challenge);
    expect(page.status).toBe(200);
    expect(page.body).toContain("Connect My coding agent?");
    const { redirect } = await answer("approve");
    expect(redirect.origin + redirect.pathname).toBe(REDIRECT);
    expect(redirect.searchParams.get("state")).toBe("st");

    const token = await exchange(reg, redirect.searchParams.get("code")!, verifier);
    expect(token.access_token).toBeTruthy();
    const agent = await stack.worker(token.access_token);
    const names = (await agent.listTools()).tools.map((t) => t.name);
    expect(names).toContain("project_for_repo");
    expect(names.filter((n) => n.startsWith("ticket_"))).toEqual([]);
    const index = (await agent.callTool({ name: "kb_index", arguments: { projectId } })) as {
      isError?: boolean;
    };
    expect(index.isError).toBeUndefined();

    // The access token is for /mcp: it opens nothing on the dashboard API.
    const dashboard = await fetch(`${stack.url}/projects`, {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    expect(dashboard.status).toBe(401);
  });

  it("gives each person an OAuth client for their mcp.json, which an agent signs in with", async () => {
    await start();
    const projectId = await stack.linkChannel("chan-1");
    const mine = async () =>
      json(`${stack.url}/me/mcp`, { headers: { authorization: `Bearer ${stack.operatorToken}` } });
    const { url, clientId } = await mine();
    expect(url).toBe(`${stack.url}/mcp`);
    expect((await mine()).clientId).toBe(clientId);

    // The agent was told only the client id: it finds the server from the 401 and picks a port.
    const reg = await register();
    const agent = { ...reg, clientId };
    const loopback = "http://127.0.0.1:53682/callback";
    const { verifier, challenge } = pkce();
    const { answer } = await authorize(agent, challenge, loopback);
    const { redirect } = await answer("approve");
    expect(redirect.origin + redirect.pathname).toBe(loopback);
    const token = await exchange(agent, redirect.searchParams.get("code")!, verifier, loopback);
    const client = await stack.worker(token.access_token);
    const index = (await client.callTool({ name: "kb_index", arguments: { projectId } })) as {
      isError?: boolean;
    };
    expect(index.isError).toBeUndefined();

    // A caller who is no dashboard user gets no client.
    const member = await fetch(`${stack.url}/me/mcp`, {
      headers: { authorization: `Bearer ${SERVICE_TOKEN}` },
    });
    expect(member.status).toBe(403);
  });

  it("sends the agent back with an error when the person denies it", async () => {
    await start();
    const reg = await register();
    const { answer } = await authorize(reg, pkce().challenge);
    const { redirect } = await answer("deny");
    expect(redirect.origin + redirect.pathname).toBe(REDIRECT);
    expect(redirect.searchParams.get("error")).toBe("access_denied");
    expect(redirect.searchParams.get("code")).toBeNull();
  });

  it("refuses a consent that is forged or comes from another site", async () => {
    await start();
    const reg = await register();
    const { page } = await authorize(reg, pkce().challenge);
    const post = (query: string, origin: string) =>
      fetch(`${stack.url}/oauth/consent`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: page.cookie(stack.url),
          origin,
        },
        body: new URLSearchParams({ query, decision: "approve" }),
      });
    expect((await post("client_id=x&sig=forged", stack.url)).status).toBe(400);
    expect((await post("client_id=x", "https://evil.example")).status).toBe(403);
    // The page can't be framed, since a click on it grants access.
    expect((await fetch(`${stack.url}/oauth/consent`)).headers.get("x-frame-options")).toBe("DENY");
  });

  it("refuses a token for another resource, or none", async () => {
    await start();
    const reg = await register();
    expect((await fetch(`${stack.url}/mcp`, { method: "POST" })).status).toBe(401);
    await expect(stack.worker("not.a.jwt")).rejects.toThrow(/Unauthorized/);
    expect(reg.resource).toBe(`${stack.url}/mcp`);
  });

  it("offers no OAuth unless MCP_OAUTH is set", async () => {
    await start(false);
    const challenge = await fetch(`${stack.url}/mcp`, { method: "POST" });
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get("www-authenticate")).toBeNull();
    for (const path of [
      "/.well-known/oauth-protected-resource/mcp",
      "/oauth/login",
      "/oauth/consent",
    ]) {
      expect((await fetch(`${stack.url}${path}`, { redirect: "manual" })).status).toBe(404);
    }
    expect(
      (await fetch(`${stack.url}/oauth/consent`, { method: "POST", body: new URLSearchParams() }))
        .status,
    ).toBe(404);
    const me = await fetch(`${stack.url}/me/mcp`, {
      headers: { authorization: `Bearer ${stack.operatorToken}` },
    });
    expect(me.status).toBe(404);
  });
});
