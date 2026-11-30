import { classifierReturning } from "@project-os/testing";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { forwardCommand } from "../../../packages/channel-discord/src/commands.ts";
import { fakeCommand } from "../../../packages/channel-discord/src/fake.ts";
import { browse } from "./browse.ts";
import { type Stack, startStack } from "./stack.ts";

// With a Discord OAuth client set, a connect link made for a Discord user completes only in a
// browser that signs in to Discord as that same user. A link opened by anyone else links
// nothing, and the provider is never reached. Discord is the fake OAuth server too:
// `stack.oauth.discordId` is who the browser signs in to Discord as.

const CHANNEL = "chan-1";
const ada = { channelId: CHANNEL, userId: "u-ada", name: "Ada" };

let stack: Stack;
beforeEach(async () => {
  stack = await startStack({
    classifier: classifierReturning("new_request"),
    connections: true,
    discordOAuth: true,
  });
  await stack.linkChannel(CHANNEL);
});
afterEach(() => stack.stop());

const slash = (name: string, options: Record<string, string> = {}) =>
  forwardCommand(stack.coordinator, fakeCommand(ada, name, options)!, fetch);

const linkFor = async (provider: string) => {
  const reply = await slash("connect", { provider });
  return /(http:\/\/\S+\/connect\/\S+)/.exec(reply.content)![1]!;
};

const githubReached = () =>
  stack.oauth!.authorizeRequests.some((q) => q.get("client_id") === "h-client");

describe("connect links prove the Discord user", () => {
  it("links once the browser signs in to Discord as the link's owner", async () => {
    const link = await linkFor("github");
    const confirm = await browse(link);
    expect(confirm.body).toContain("Discord user <strong>Ada</strong> (id u-ada)");
    expect(confirm.body).toContain("sign in to Discord");

    const page = await browse(link, undefined, "POST");
    expect(page.url).toContain("/connect/done?provider=github");
    expect((await slash("connections")).content).toContain("GitHub (ada-gh)");
    const discord = stack.oauth!.authorizeRequests.find((q) => q.get("client_id") === "d-client");
    expect(discord?.get("scope")).toBe("identify");
    expect(discord?.get("redirect_uri")).toBe(`${stack.url}/connect/discord/callback`);
  });

  it("refuses a browser signed in to Discord as someone else, before the provider", async () => {
    stack.oauth!.discordId = "u-bob";
    stack.oauth!.discordUsername = "bob";
    const link = await linkFor("github");
    const page = await browse(link, undefined, "POST");
    expect(page.status).toBe(403);
    expect(page.body).toContain("Discord user <strong>Ada</strong> (id u-ada)");
    expect(page.body).toContain("<strong>bob</strong> (id u-bob)");
    expect(githubReached()).toBe(false);
    expect((await slash("connections")).content).toContain("haven't linked");
    expect((await browse(link, undefined, "POST")).status).toBe(410);
  });

  it("takes Discord's answer only in the browser that was sent to Discord", async () => {
    const link = await linkFor("github");
    const post = await fetch(link, { method: "POST", redirect: "manual" });
    const toDiscord = new URL(post.headers.get("location")!);
    expect(toDiscord.pathname).toBe("/discord/authorize");
    const back = await fetch(toDiscord, { redirect: "manual" });
    // Another browser, without the cookie the POST set, follows Discord's redirect.
    const elsewhere = await browse(back.headers.get("location")!);
    expect(elsewhere.status).toBe(410);
    expect(githubReached()).toBe(false);
    expect((await slash("connections")).content).toContain("haven't linked");
  });

  it("takes Discord's answer once: a replayed redirect links nothing more", async () => {
    const link = await linkFor("github");
    const post = await fetch(link, { method: "POST", redirect: "manual" });
    const cookie = post.headers.getSetCookie()[0]!.split(";")[0]!;
    const back = await fetch(post.headers.get("location")!, { redirect: "manual" });
    const callback = back.headers.get("location")!;
    const first = await fetch(callback, { headers: { cookie }, redirect: "manual" });
    expect(first.status).toBe(303);
    const again = await fetch(callback, { headers: { cookie }, redirect: "manual" });
    expect(again.status).toBe(410);
  });

  it("links nothing when Discord refuses the code exchange", async () => {
    stack.oauth!.discordCredentials = "d-client:rotated-secret";
    const page = await browse(await linkFor("github"), undefined, "POST");
    expect(page.status).toBe(502);
    expect(page.body).toContain("Nothing was linked");
    expect(githubReached()).toBe(false);
  });

  it("links nothing when Discord's answer names no user", async () => {
    stack.oauth!.malformedUserInfo = "missing";
    const page = await browse(await linkFor("github"), undefined, "POST");
    expect(page.status).toBe(502);
    expect(githubReached()).toBe(false);
  });

  it("links nothing when the person cancels on Discord", async () => {
    stack.oauth!.discordDenied = true;
    const page = await browse(await linkFor("github"), undefined, "POST");
    expect(page.status).toBe(400);
    expect(page.body).toContain("Nothing was linked");
    expect(githubReached()).toBe(false);
  });

  it("links nothing when Discord won't say who signed in", async () => {
    stack.oauth!.failUserInfo = true;
    const page = await browse(await linkFor("github"), undefined, "POST");
    expect(page.status).toBe(502);
    expect(githubReached()).toBe(false);
    expect((await slash("connections")).content).toContain("haven't linked");
  });

  it("keeps shared-account links working without a Discord sign-in", async () => {
    const res = await fetch(`${stack.url}/shared-accounts`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${stack.operatorToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ provider: "github", label: "Ops bot" }),
    });
    const { connectUrl } = (await res.json()) as { connectUrl: string };
    expect((await browse(connectUrl)).body).toContain(
      "the shared account <strong>Ops bot</strong>",
    );
    const page = await browse(connectUrl, undefined, "POST");
    expect(page.url).toContain("/connect/done?provider=github");
    expect(stack.oauth!.authorizeRequests.some((q) => q.get("client_id") === "d-client")).toBe(
      false,
    );
  });
});
