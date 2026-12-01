import { type Client, MessagePayload, type TextChannel } from "discord.js";
import { describe, expect, it } from "vite-plus/test";
import { allowedMentions, createReplyApp } from "./reply.ts";

/** What discord.js would send to Discord, for a client set up the way `createDiscord` does it. */
const wire = (message: ConstructorParameters<typeof MessagePayload>[1]) => {
  const client = { options: { allowedMentions: allowedMentions() } } as unknown as Client;
  const channel = { client } as unknown as TextChannel;
  return new MessagePayload(channel, message).resolveBody().body as {
    allowed_mentions: unknown;
  };
};

const content = "@everyone @here <@&1> <@2> the estimate is ready";

describe("mentions", () => {
  it("pings nobody from a message that doesn't say whom to ping", () => {
    expect(wire({ content }).allowed_mentions).toEqual({ parse: [], users: [] });
  });

  it("pings only the listed users, never everyone or a role", () => {
    expect(wire({ content, allowedMentions: allowedMentions(["2"]) }).allowed_mentions).toEqual({
      parse: [],
      users: ["2"],
    });
  });

  it.each([
    ["a plain reply", {}, undefined],
    ["a reply that must notify someone", { pingUserIds: ["2"] }, ["2"]],
  ])("passes on whom to ping for %s", async (_, extra, expected) => {
    const calls: unknown[] = [];
    const app = createReplyApp(async (_target, _content, _files, pings) => void calls.push(pings));
    await app.handle(
      new Request("http://localhost/reply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channelType: "discord", channelId: "c1", content, ...extra }),
      }),
    );
    expect(calls).toEqual([expected]);
  });
});
