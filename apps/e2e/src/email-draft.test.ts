import { IntentClassifier } from "@project-os/core";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { fakeInbound, type FakeSpeaker } from "../../../packages/channel-discord/src/fake.ts";
import { forwardInbound } from "../../../packages/channel-discord/src/forward.ts";
import { type Stack, startStack } from "./stack.ts";

// A Worker has a reply to an outside email ready. The Coordinator posts it in the ticket's
// thread as an embed with an "Open in email" button; the button's page hands off to `mailto:`.
// Nothing is ever sent.

const CHANNEL = "chan-1";
const ada: FakeSpeaker = { channelId: CHANNEL, userId: "u1", name: "Ada" };
const classifier = Layer.succeed(IntentClassifier, {
  classify: () => Effect.succeed({ intent: "new_request", confidence: 1 }),
});

let stack: Stack;
let mcp: Awaited<ReturnType<Stack["worker"]>>;
let ticketId: string;

const tool = async (name: string, args: Record<string, unknown>) => {
  const out = (await mcp.callTool({ name, arguments: args })) as {
    structuredContent?: any;
    isError?: boolean;
    content?: Array<{ text: string }>;
  };
  return out.isError ? { error: out.content?.[0]?.text } : out.structuredContent;
};

beforeEach(async () => {
  stack = await startStack({ classifier });
  const { workerId, secret } = await stack.registerSharedWorker();
  mcp = await stack.worker(secret);
  await stack.linkChannel(CHANNEL);
  await forwardInbound(
    stack.coordinator,
    fakeInbound(ada, "answer the client's pricing email", { id: "msg-1" })!,
    fetch,
  );
  const [ticket] = (await tool("ticket_list_assigned", { workerId })).tickets;
  ticketId = ticket.id;
  await tool("ticket_claim", { ticketId, workerId });
});
afterEach(() => stack.stop());

const DRAFT = {
  to: "client@example.com",
  subject: "Re: Pricing & plans",
  body: "Hi Sam,\n\nThanks for asking. The Team plan is $20 & includes 5 seats.\n\nBest regards",
};

describe("email drafts", () => {
  it("posts the draft in the ticket's thread with an Open in email link button", async () => {
    const out = await tool("ticket_draft_reply", { ticketId, ...DRAFT, cc: "boss@example.com" });

    expect(out.openUrl).toBe(`${stack.coordinator.url}/drafts/${out.draftId}`);
    expect(stack.prompts).toHaveLength(1);
    const posted = stack.prompts[0]!;
    expect(posted.target).toEqual({ channelId: CHANNEL, threadId: "discord-thread-1" });
    expect(posted.content).toContain("Nothing has been sent");
    expect(posted.embeds![0]).toMatchObject({
      title: "✉️ Re: Pricing & plans",
      description: DRAFT.body,
      fields: [
        { name: "To", value: "client@example.com" },
        { name: "Cc", value: "boss@example.com" },
      ],
    });
    expect(posted.components[0]!.components).toEqual([
      { type: 2, style: 5, label: "Open in email", url: out.openUrl },
    ]);
    const { events } = await tool("ticket_get", { ticketId });
    expect(events.at(-1).body).toContain("Drafted an email reply");
  });

  it("serves a page that opens the draft in the mail client", async () => {
    const { openUrl } = await tool("ticket_draft_reply", {
      ticketId,
      ...DRAFT,
      cc: "boss@example.com",
    });

    const res = await fetch(openUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    const href = html.match(/id="open" href="([^"]+)"/)![1]!.replaceAll("&amp;", "&");
    expect(
      href.startsWith(
        "mailto:client%40example.com?cc=boss%40example.com&subject=Re%3A%20Pricing%20%26%20plans&body=",
      ),
    ).toBe(true);
    expect(new URL(href).searchParams.get("cc")).toBe("boss@example.com");
    const body = new URL(href).searchParams.get("body");
    expect(body).toBe(DRAFT.body.replaceAll("\n", "\r\n"));
  });

  it("says an unknown draft link has expired", async () => {
    const res = await fetch(`${stack.coordinator.url}/drafts/nope`);
    expect(res.status).toBe(404);
  });
});
