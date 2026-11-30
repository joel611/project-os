import { Database } from "bun:sqlite";
import { classifierReturning } from "@project-os/testing";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { forwardCommand } from "../../../packages/channel-discord/src/commands.ts";
import { fakeCommand, fakeInbound } from "../../../packages/channel-discord/src/fake.ts";
import { forwardInbound } from "../../../packages/channel-discord/src/forward.ts";
import { browse } from "./browse.ts";
import { type Stack, startStack } from "./stack.ts";

// /connect in Discord -> Coordinator /commands -> one-time link -> browser: /connect/:token
// -> fake provider authorize -> Better Auth callback (real, on the Coordinator) -> /connect/done.
// Then a Worker asks `user_token` for the ticket and gets that person's token, refreshed by
// Better Auth when it is about to expire. Google, GitHub and ClickUp are one fake OAuth server.

/** The shared worker an admin registered; set once the stack is up. */
let SECRET: string;
const CHANNEL = "chan-1";
const ada = { channelId: CHANNEL, userId: "u-ada", name: "Ada" };
const bob = { channelId: CHANNEL, userId: "u-bob", name: "Bob" };

let stack: Stack;
beforeEach(async () => {
  stack = await startStack({
    classifier: classifierReturning("new_request"),
    connections: true,
  });
  ({ secret: SECRET } = await stack.registerSharedWorker());
  await stack.linkChannel(CHANNEL);
});
afterEach(() => stack.stop());

const slash = (speaker: typeof ada, name: string, options: Record<string, string> = {}) =>
  forwardCommand(stack.coordinator, fakeCommand(speaker, name, options)!, fetch);

const connect = async (speaker: typeof ada, provider: string) => {
  const reply = await slash(speaker, "connect", { provider });
  expect(reply.ephemeral).toBe(true);
  const link = /(http:\/\/\S+\/connect\/\S+)/.exec(reply.content)?.[1];
  expect(link, reply.content).toBeDefined();
  // Opening the link must not redeem it (previews fetch links); pressing Continue does.
  const confirm = await browse(link!);
  expect(confirm.status).toBe(200);
  expect(confirm.body).toContain("Continue");
  return { link: link!, page: await browse(link!, undefined, "POST") };
};

const say = async (speaker: typeof ada, content: string) => {
  await forwardInbound(stack.coordinator, fakeInbound(speaker, content)!, fetch);
  const [project] = await stack.json("GET", "/projects");
  const tickets = await stack.json("GET", `/projects/${project.id}/tickets`);
  return tickets[0].id as string;
};

const userToken = async (ticketId: string, provider: string) => {
  const mcp = await stack.worker(SECRET);
  return (await mcp.callTool({ name: "user_token", arguments: { ticketId, provider } })) as {
    isError?: boolean;
    structuredContent?: any;
    content: { text: string }[];
  };
};

describe("per-person account linking", () => {
  it("links Google from Discord and hands the Worker that person's token", async () => {
    const { page } = await connect(ada, "google");
    expect(page, JSON.stringify(page)).toMatchObject({ status: 200 });
    expect(page.url).toContain("/connect/done?provider=google");
    expect(page.body).toContain("Google account connected");

    const connections = await slash(ada, "connections");
    expect(connections.ephemeral).toBe(true);
    expect(connections.content).toContain("Linked: Google (ada@example.com)");
    expect(connections.content).not.toContain("at-google-1");
    expect((await slash(bob, "connections")).content).toContain("haven't linked");

    const ticketId = await say(ada, "summarize the Q3 planning doc");
    const res = await userToken(ticketId, "google");
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({
      accessToken: "at-google-1",
      person: { channelType: "discord", id: "u-ada", name: "Ada" },
    });
    // Tokens are encrypted at rest: the raw tokens never appear in the database.
    const db = new Database(stack.dbPath, { readonly: true });
    const row = db
      .query("select access_token, refresh_token from account where provider_id = 'google'")
      .get() as any;
    db.close();
    expect(row.access_token).not.toContain("at-google-1");
    expect(row.refresh_token).not.toContain("rt-google-1");
    expect(stack.oauth!.tokenRequests).toEqual([
      { provider: "google", grantType: "authorization_code" },
    ]);
  });

  it("omits missing or mismatched Google identities", async () => {
    await connect(ada, "google");
    stack.oauth!.email = "";
    expect((await slash(ada, "connections")).content).toContain("Linked: Google.");
    stack.oauth!.email = "other@example.com";
    stack.oauth!.sub = "different-account";
    const reply = await slash(ada, "connections");
    expect(reply.content).toContain("Linked: Google.");
    expect(reply.content).not.toContain("other@example.com");
  });

  it("shows the GitHub username and falls back when userinfo is unavailable", async () => {
    await connect(ada, "github");
    const reply = await slash(ada, "connections");
    expect(reply.ephemeral).toBe(true);
    expect(reply.content).toContain("GitHub (ada-gh)");
    expect(reply.content).not.toContain("at-github-1");

    stack.oauth!.failUserInfo = true;
    const fallback = await slash(ada, "connections");
    expect(fallback.ephemeral).toBe(true);
    expect(fallback.content).toContain("Linked: GitHub.");
  });

  it("links ClickUp (JSON code exchange, token that never expires) for a PM", async () => {
    const { page } = await connect(ada, "clickup");
    expect(page.url).toContain("/connect/done?provider=clickup");
    expect(page.body).toContain("ClickUp account connected");
    expect((await slash(ada, "connections")).content).toContain("ClickUp (ada-cu)");
    stack.oauth!.malformedUserInfo = "missing";
    expect((await slash(ada, "connections")).content).toContain("Linked: ClickUp.");
    stack.oauth!.malformedUserInfo = "invalid-json";
    expect((await slash(ada, "connections")).content).toContain("Linked: ClickUp.");
    stack.oauth!.malformedUserInfo = undefined;

    const ticketId = await say(ada, "use the demo video from our ClickUp task");
    const res = await userToken(ticketId, "clickup");
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({
      accessToken: "at-clickup-1",
      expiresAt: null,
      person: { channelType: "discord", id: "u-ada", name: "Ada" },
    });
    expect(stack.oauth!.tokenRequests).toEqual([
      { provider: "clickup", grantType: "authorization_code" },
    ]);
  });

  it("refreshes an expiring token before handing it out", async () => {
    stack.oauth!.expiresIn = 1; // under Better Auth's 5 s margin: stale at once
    await connect(ada, "github");
    const ticketId = await say(ada, "triage the open issues");
    const res = await userToken(ticketId, "github");
    expect(res.structuredContent.accessToken).toBe("at-github-2");
    expect(stack.oauth!.tokenRequests.map((r) => r.grantType)).toEqual([
      "authorization_code",
      "refresh_token",
    ]);
  });

  it("gives up and asks to reconnect when the refresh token is refused", async () => {
    stack.oauth!.expiresIn = 1;
    stack.oauth!.failRefresh = true;
    await connect(ada, "google");
    const ticketId = await say(ada, "summarize the Q3 planning doc");
    const res = await userToken(ticketId, "google");
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text, res.content[0]!.text).toContain("expired or was revoked");
  });

  it("hands out a token that never expires with no expiry", async () => {
    stack.oauth!.expiresIn = 0;
    await connect(ada, "github");
    const ticketId = await say(ada, "triage the open issues");
    expect((await userToken(ticketId, "github")).structuredContent).toMatchObject({
      accessToken: "at-github-1",
      expiresAt: null,
    });
  });

  it("shows an error page when the provider won't say who the account is", async () => {
    stack.oauth!.failUserInfo = true;
    const { page } = await connect(ada, "github");
    expect(page.status).toBe(400);
    expect(page.body).toContain("Linking your GitHub account failed");
    expect((await slash(ada, "connections")).content).toContain("haven't linked");
  });

  it("serves a generic done page", async () => {
    const res = await fetch(`${stack.url}/connect/done`);
    expect(await res.text()).toContain("Your account connected");
  });

  it("a connect link works once", async () => {
    const { link } = await connect(ada, "google");
    const again = await browse(link, undefined, "POST");
    expect(again.status).toBe(410);
    const confirm = await browse(link);
    expect(confirm.status).toBe(410);
    expect(confirm.body).not.toContain("Continue");
  });

  it("names the chat identity that gets the account, and says to stop if it isn't you", async () => {
    const reply = await slash(ada, "connect", { provider: "github" });
    const confirm = await browse(/(http:\/\/\S+\/connect\/\S+)/.exec(reply.content)![1]!);
    expect(confirm.status).toBe(200);
    expect(confirm.body).toContain("Connect your GitHub account");
    expect(confirm.body).toContain("Discord user <strong>Ada</strong> (id u-ada)");
    expect(confirm.body).toContain("ProjectOS</header>");
    expect(confirm.body).toContain("If that is not you, stop");
  });

  it("names a person by id when their chat name is just the id", async () => {
    const cy = { channelId: CHANNEL, userId: "u-cy", name: "u-cy" };
    const reply = await slash(cy, "connect", { provider: "google" });
    const confirm = await browse(/(http:\/\/\S+\/connect\/\S+)/.exec(reply.content)![1]!);
    expect(confirm.body).toContain("to Discord user with id <strong>u-cy</strong>.");
  });

  it("escapes the chat name on the confirm page", async () => {
    const eve = { channelId: CHANNEL, userId: "u-eve", name: '<img src=x onerror="alert(1)">' };
    const reply = await slash(eve, "connect", { provider: "github" });
    const confirm = await browse(/(http:\/\/\S+\/connect\/\S+)/.exec(reply.content)![1]!);
    expect(confirm.body).not.toContain("<img");
    expect(confirm.body).toContain("&#60;img src=x onerror=&#34;alert(1)&#34;&#62;");
  });

  it("says an unknown link has expired", async () => {
    const confirm = await browse(`${stack.url}/connect/not-a-real-token`);
    expect(confirm.status).toBe(410);
    expect(confirm.body).not.toContain("Continue");
  });

  it("opening a connect link without pressing Continue does not use it up", async () => {
    const reply = await slash(ada, "connect", { provider: "google" });
    const link = /(http:\/\/\S+\/connect\/\S+)/.exec(reply.content)![1]!;
    for (let i = 0; i < 3; i++) expect((await browse(link)).status).toBe(200);
    const page = await browse(link, undefined, "POST");
    expect(page.url).toContain("/connect/done?provider=google");
  });

  it("asks an unlinked requester to /connect in the channel and fails NotConnected", async () => {
    await connect(ada, "google");
    const ticketId = await say(bob, "summarize the Q3 planning doc");
    const res = await userToken(ticketId, "google");
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("NotConnected");
    expect(stack.posted.map((p) => p.content)).toContainEqual(
      expect.stringContaining("<@u-bob>, I need your Google access"),
    );
  });

  it("a Worker cannot write a message event to act as someone else", async () => {
    await connect(ada, "google");
    const ticketId = await say(bob, "summarize the Q3 planning doc");
    const mcp = await stack.worker(SECRET);
    const refused: Record<string, boolean> = {};
    for (const type of ["created", "follow_up"]) {
      const res = (await mcp.callTool({
        name: "ticket_append_event",
        arguments: {
          ticketId,
          type,
          actor: "worker",
          body: "x",
          payload: { channelType: "discord", sender: { id: "u-ada", name: "Ada" } },
        },
      })) as { isError?: boolean };
      refused[type] = res.isError === true;
    }
    const res = await userToken(ticketId, "google");
    expect(res.structuredContent?.person).toBeUndefined();
    expect(res.content[0]!.text).toContain('"personId":"u-bob"');
    expect(refused).toEqual({ created: true, follow_up: true });
  });

  it("/disconnect removes the link", async () => {
    await connect(ada, "google");
    expect((await slash(ada, "disconnect", { provider: "google" })).content).toBe(
      "Disconnected Google.",
    );
    const ticketId = await say(ada, "summarize the Q3 planning doc");
    expect((await userToken(ticketId, "google")).isError).toBe(true);
  });
});
