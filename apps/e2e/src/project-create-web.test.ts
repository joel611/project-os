import { classifierReturning } from "@project-os/testing";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { fakeInbound } from "../../../packages/channel-discord/src/fake.ts";
import { forwardInbound } from "../../../packages/channel-discord/src/forward.ts";
import { browse } from "./browse.ts";
import { type Stack, startStack } from "./stack.ts";

// The dashboard's New Project form: a member's POST /projects -> HTTP ChannelGateway -> Discord
// adapter /channels -> linked reply channel, whose messages then become the project's tickets.

const ADA = "ada@example.com";
let stack: Stack;
afterEach(() => stack.stop());

const signIn = async () => {
  const landed = new URL((await browse(`${stack.url}/sign-in/google`)).url);
  const verified = await fetch(`${stack.url}/api/auth/one-time-token/verify`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: landed.searchParams.get("ott")! }),
  });
  return verified.headers.get("set-auth-token")!;
};

const call = async (token: string, method: string, path: string, json?: unknown) => {
  const res = await fetch(`${stack.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(json !== undefined && { "content-type": "application/json" }),
    },
    ...(json !== undefined && { body: JSON.stringify(json) }),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};

describe("a member creates a project from the dashboard", () => {
  it("creates its Discord channel when asked and routes the channel's messages to it", async () => {
    stack = await startStack({
      classifier: classifierReturning("new_request"),
      connections: true,
      allowedDomains: ["example.com"],
    });
    stack.oauth!.hd = "example.com";
    const ada = await signIn();
    expect((await call(ada, "GET", "/me")).body.role).toBe("member");

    const created = await call(ada, "POST", "/projects", {
      name: "Acme Site",
      customInstructions: "Be brief",
      createChannel: true,
    });
    expect(created.status).toBe(201);
    expect(stack.createdChannels).toEqual(["Acme Site"]);
    expect(created.body).toMatchObject({
      project: { name: "Acme Site", customInstructions: "Be brief" },
      source: { type: "discord_channel", externalId: "discord-new-1", isDefaultResponse: true },
      channelError: null,
    });
    const projectId = created.body.project.id as string;

    const inbound = fakeInbound(
      { channelId: "discord-new-1", userId: "u1", name: "Bob" },
      "please add dark mode",
    );
    await forwardInbound(stack.coordinator, inbound!, fetch);
    const tickets = await stack.json("GET", `/projects/${projectId}/tickets`);
    expect(tickets).toMatchObject([{ title: "please add dark mode" }]);

    // She adds a source; changing the project or its sources stays an admin's.
    const source = await call(ada, "POST", `/projects/${projectId}/sources`, {
      type: "github_repo",
      externalId: "acme/web",
      name: "acme/web",
      alias: "web",
    });
    expect(source.status).toBe(201);
    expect((await call(ada, "PATCH", `/projects/${projectId}`, { name: "Acme" })).status).toBe(403);
    const sourcePath = `/projects/${projectId}/sources/${source.body.id}`;
    expect((await call(ada, "DELETE", sourcePath)).status).toBe(403);
  });

  it("only creates the project when the box is left unticked", async () => {
    stack = await startStack({
      classifier: classifierReturning("new_request"),
      connections: true,
      allowedEmails: [ADA],
    });
    const ada = await signIn();
    const created = await call(ada, "POST", "/projects", { name: "Acme" });
    expect(created.body).toMatchObject({ project: { name: "Acme" }, source: null });
    expect(stack.createdChannels).toEqual([]);
    expect((await call(ada, "GET", "/projects")).body).toHaveLength(1);
  });
});
