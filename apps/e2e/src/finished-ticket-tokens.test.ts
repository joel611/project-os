import { classifierReturning } from "@project-os/testing";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { forwardCommand } from "../../../packages/channel-discord/src/commands.ts";
import {
  fakeCommand,
  fakeInbound,
  type FakeSpeaker,
} from "../../../packages/channel-discord/src/fake.ts";
import { forwardInbound } from "../../../packages/channel-discord/src/forward.ts";
import { browse } from "./browse.ts";
import { type Stack, startStack } from "./stack.ts";

// A Worker acts as a ticket's requester (`user_token`, or the credential proxy with the ticket
// named in x-project-os-ticket) only while it works that ticket. Once the ticket is completed,
// both stop handing out the requester's token, while the Worker can still read the ticket.

const CHANNEL = "chan-1";
const ada: FakeSpeaker = { channelId: CHANNEL, userId: "u-ada", name: "Ada" };

let stack: Stack;
let github: ReturnType<typeof Bun.serve>;
/** Authorization headers that reached fake GitHub. */
let upstream: Array<string | null>;

beforeEach(async () => {
  upstream = [];
  github = Bun.serve({
    port: 0,
    fetch: (req) => {
      upstream.push(req.headers.get("authorization"));
      return Response.json({ login: "ada" });
    },
  });
  stack = await startStack({
    classifier: classifierReturning("new_request"),
    connections: true,
    credentialProxy: { origins: { github: `http://localhost:${github.port}` } },
  });
});
afterEach(async () => {
  await stack.stop();
  await github.stop(true);
});

describe("a finished ticket's tokens", () => {
  it("are issued while the Worker works the ticket and refused once it is completed", async () => {
    const { workerId, secret, mcp } = await stack.registerSharedWorker();
    const reply = await forwardCommand(
      stack.coordinator,
      fakeCommand(ada, "connect", { provider: "github" })!,
      fetch,
    );
    const link = /(http:\/\/\S+\/connect\/\S+)/.exec(reply.content)![1]!;
    expect((await browse(link, undefined, "POST")).status).toBe(200);
    const projectId = await stack.linkChannel(CHANNEL);
    await forwardInbound(stack.coordinator, fakeInbound(ada, "check my repo")!, fetch);
    const [ticket] = await stack.json("GET", `/projects/${projectId}/tickets`);

    const call = async (name: string, args: Record<string, unknown>) =>
      (await mcp.callTool({ name, arguments: args })) as {
        isError?: boolean;
        structuredContent?: any;
        content: Array<{ text: string }>;
      };
    const userToken = () => call("user_token", { ticketId: ticket.id, provider: "github" });
    const egress = () =>
      fetch(`${stack.url}/egress/github/user`, {
        headers: { authorization: `Bearer ${secret}`, "x-project-os-ticket": ticket.id },
      });

    await call("ticket_claim", { ticketId: ticket.id, workerId });
    expect((await userToken()).structuredContent).toMatchObject({ person: { id: "u-ada" } });
    expect((await egress()).status).toBe(200);
    expect(upstream).toHaveLength(1);

    await call("ticket_update_status", { ticketId: ticket.id, status: "completed" });

    const refused = await userToken();
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("WorkerUnauthorized");
    const proxied = await egress();
    expect(proxied.status).toBe(403);
    expect(await proxied.json()).toMatchObject({ error: "WorkerUnauthorized" });
    expect(upstream).toHaveLength(1);

    // The Worker can't put the ticket back to work itself, and can still read it.
    const reopened = await call("ticket_update_status", {
      ticketId: ticket.id,
      status: "in_progress",
    });
    expect(reopened.content[0]!.text).toContain("InvalidTransition");
    expect((await call("ticket_get", { ticketId: ticket.id })).isError).toBeFalsy();
  });
});
