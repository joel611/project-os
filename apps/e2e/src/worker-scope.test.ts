import { classifierReturning } from "@project-os/testing";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { fakeInbound } from "../../../packages/channel-discord/src/fake.ts";
import { forwardInbound } from "../../../packages/channel-discord/src/forward.ts";
import { type Stack, startStack } from "./stack.ts";

// A Worker reaches a project's memory and sources, and a ticket's prompts, only through a ticket
// it holds: assigned to it and not finished. Any other caller gets WorkerUnauthorized.

let stack: Stack;
beforeEach(async () => {
  stack = await startStack({ classifier: classifierReturning("new_request") });
});
afterEach(() => stack.stop());

type Mcp = Awaited<ReturnType<Stack["worker"]>>;

/** The tool's result, or the `_tag` it failed with. */
const call = async (mcp: Mcp, name: string, args: Record<string, unknown>) => {
  const res = (await mcp.callTool({ name, arguments: args })) as {
    isError?: boolean;
    structuredContent?: any;
    content: Array<{ text: string }>;
  };
  return res.isError
    ? { failed: JSON.parse(res.content[0]!.text)._tag as string }
    : res.structuredContent;
};

const refused = { failed: "WorkerUnauthorized" };

/** `userId` asks for something in `channelId`; the ticket it opens ends up with `workerId`. */
const ticketFor = async (
  request: { readonly channelId: string; readonly userId: string; readonly content: string },
  projectId: string,
  workerId: string,
) => {
  type Listed = { readonly id: string; readonly workerId: string | null };
  const list = (): Promise<Listed[]> => stack.json("GET", `/projects/${projectId}/tickets`);
  const before = (await list()).map((t) => t.id);
  const { content, ...from } = request;
  await forwardInbound(
    stack.coordinator,
    fakeInbound({ ...from, name: from.userId }, content)!,
    fetch,
  );
  const ticket = (await list()).find((t) => !before.includes(t.id))!;
  if (ticket.workerId !== workerId) {
    await stack.json("POST", `/tickets/${ticket.id}/assign`, { workerId });
  }
  return ticket.id;
};

const note = (projectId: string, extra: Record<string, unknown> = {}) => ({
  projectId,
  type: "note",
  title: "Stack",
  content: "Bun",
  ...extra,
});

describe("worker scope", () => {
  it("reaches the project and prompts of a ticket it holds, until the ticket is done", async () => {
    const projectId = await stack.linkChannel("chan-1");
    const box = await stack.registerSharedWorker("box");
    const ticketId = await ticketFor(
      { channelId: "chan-1", userId: "u-ada", content: "please add dark mode" },
      projectId,
      box.workerId,
    );

    // The Watcher lists sources before the session claims the ticket.
    expect(await call(box.mcp, "project_sources_list", { projectId })).toMatchObject({
      sources: [{ type: "discord_channel", externalId: "chan-1" }],
    });
    await call(box.mcp, "ticket_claim", { ticketId, workerId: box.workerId });
    expect(await call(box.mcp, "project_memory_read", { projectId })).toEqual({ entries: [] });
    const written = await call(box.mcp, "project_memory_write", note(projectId, { ticketId }));
    expect(written.entry).toMatchObject({ projectId, ticketId, title: "Stack" });
    const { prompt } = await call(box.mcp, "ticket_ask", {
      ticketId,
      kind: "approval",
      question: "Ship it?",
    });
    expect(await call(box.mcp, "ticket_get_prompt", { promptId: prompt.id })).toMatchObject({
      prompt: { id: prompt.id, status: "pending" },
    });

    await call(box.mcp, "ticket_update_status", { ticketId, status: "completed" });
    expect(await call(box.mcp, "project_memory_read", { projectId })).toEqual(refused);
    expect(await call(box.mcp, "project_memory_write", note(projectId))).toEqual(refused);
    expect(await call(box.mcp, "project_sources_list", { projectId })).toEqual(refused);
  });

  it("keeps a worker out of projects and prompts it holds no ticket in", async () => {
    const p1 = await stack.linkChannel("chan-1");
    const p2 = await stack.linkChannel("chan-2");
    const box = await stack.registerSharedWorker("box");
    const t1 = await ticketFor(
      { channelId: "chan-1", userId: "u-ada", content: "please add dark mode" },
      p1,
      box.workerId,
    );
    await call(box.mcp, "ticket_claim", { ticketId: t1, workerId: box.workerId });
    const { prompt } = await call(box.mcp, "ticket_ask", {
      ticketId: t1,
      kind: "approval",
      question: "Ship it?",
    });

    const stranger = await stack.worker(await stack.sandboxToken("daytona-other"));
    expect(await call(stranger, "project_memory_read", { projectId: p1 })).toEqual(refused);
    expect(await call(stranger, "project_memory_write", note(p1))).toEqual(refused);
    expect(await call(stranger, "project_sources_list", { projectId: p1 })).toEqual(refused);
    expect(await call(stranger, "ticket_get_prompt", { promptId: prompt.id })).toEqual(refused);
    expect(await call(stranger, "ticket_get_prompt", { promptId: "no-such-prompt" })).toEqual({
      failed: "PromptNotFound",
    });

    // The worker on p1 has nothing in p2.
    expect(await call(box.mcp, "project_memory_read", { projectId: p2 })).toEqual(refused);
    expect(await call(box.mcp, "project_memory_write", note(p2))).toEqual(refused);
    expect(await call(box.mcp, "project_sources_list", { projectId: p2 })).toEqual(refused);

    // A linked ticket must be the caller's own and in the project written to.
    const spare = await stack.registerSharedWorker("spare");
    const othersTicket = await ticketFor(
      { channelId: "chan-1", userId: "u-bob", content: "check my repo" },
      p1,
      spare.workerId,
    );
    const ownTicketElsewhere = await ticketFor(
      { channelId: "chan-2", userId: "u-cy", content: "fix the footer" },
      p2,
      box.workerId,
    );
    expect(
      await call(box.mcp, "project_memory_write", note(p1, { ticketId: othersTicket })),
    ).toEqual(refused);
    expect(
      await call(box.mcp, "project_memory_write", note(p1, { ticketId: ownTicketElsewhere })),
    ).toEqual(refused);
    expect(await call(box.mcp, "project_memory_read", { projectId: p1 })).toEqual({ entries: [] });
    expect(
      (await call(box.mcp, "project_memory_write", note(p1, { ticketId: t1 }))).entry,
    ).toMatchObject({
      projectId: p1,
      ticketId: t1,
    });
  });
});
