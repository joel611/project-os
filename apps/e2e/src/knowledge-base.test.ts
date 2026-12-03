import { classifierReturning } from "@project-os/testing";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { fakeInbound } from "../../../packages/channel-discord/src/fake.ts";
import { forwardInbound } from "../../../packages/channel-discord/src/forward.ts";
import { type Stack, startStack } from "./stack.ts";

// A Worker reads and proposes Knowledge Base pages only for a project where it holds an unfinished
// ticket, the same scope as project memory. A batch that only adds pages lands at once; one that
// rewrites a page waits for an admin.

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

const page = { slug: "export", title: "Export", summary: "How export works", body: "A job." };

describe("knowledge base over MCP", () => {
  it("lets a worker holding a ticket read, search and propose, and no one else", async () => {
    const projectId = await stack.linkChannel("chan-1");
    const box = await stack.registerSharedWorker("box");
    const ticketId = await ticketFor(
      { channelId: "chan-1", userId: "u-ada", content: "please add dark mode" },
      projectId,
      box.workerId,
    );
    await call(box.mcp, "ticket_claim", { ticketId, workerId: box.workerId });

    expect(await call(box.mcp, "kb_index", { projectId })).toEqual({ pages: [] });
    const added = await call(box.mcp, "kb_propose", {
      projectId,
      ticketId,
      reason: "Export is a job",
      edits: [page],
    });
    expect(added).toMatchObject({
      applied: true,
      change: { status: "applied", sourceRef: ticketId, actor: `worker:${box.workerId}` },
    });
    // A first `schema` page steers the maintainer, so even a new one waits for an admin.
    expect(
      await call(box.mcp, "kb_propose", {
        projectId,
        reason: "Rules",
        edits: [{ ...page, slug: "schema" }],
      }),
    ).toMatchObject({ applied: false });
    expect((await call(box.mcp, "kb_read", { projectId, slug: "export" })).page.body).toBe(
      "A job.",
    );
    expect((await call(box.mcp, "kb_search", { projectId, query: "job" })).pages).toHaveLength(1);

    // Rewriting an existing page waits for an admin: the page is unchanged for now.
    const rewrite = await call(box.mcp, "kb_propose", {
      projectId,
      reason: "Rewrite",
      edits: [{ ...page, body: "Changed." }],
    });
    expect(rewrite).toMatchObject({ applied: false, change: { status: "proposed" } });
    expect((await call(box.mcp, "kb_read", { projectId, slug: "export" })).page.body).toBe(
      "A job.",
    );

    const stranger = await stack.worker(await stack.sandboxToken("daytona-other"));
    expect(await call(stranger, "kb_index", { projectId })).toEqual(refused);
    expect(await call(stranger, "kb_read", { projectId, slug: "export" })).toEqual(refused);
    expect(await call(stranger, "kb_search", { projectId, query: "job" })).toEqual(refused);
    expect(await call(stranger, "kb_propose", { projectId, reason: "x", edits: [page] })).toEqual(
      refused,
    );

    await call(box.mcp, "ticket_update_status", { ticketId, status: "completed" });
    expect(await call(box.mcp, "kb_index", { projectId })).toEqual(refused);
  });

  it("lets an admin review a worker's rewrite in the dashboard API: edit, accept, revert", async () => {
    const projectId = await stack.linkChannel("chan-1");
    const box = await stack.registerSharedWorker("box");
    const ticketId = await ticketFor(
      { channelId: "chan-1", userId: "u-ada", content: "please add dark mode" },
      projectId,
      box.workerId,
    );
    await call(box.mcp, "ticket_claim", { ticketId, workerId: box.workerId });
    const base = `/projects/${projectId}/knowledge`;

    // The admin writes a page in the editor; the worker's rewrite of it waits as proposed.
    await stack.json("PUT", `${base}/pages/export`, { ...page, expectedVersion: 0 });
    await call(box.mcp, "kb_propose", {
      projectId,
      ticketId,
      reason: "Rewrite",
      edits: [{ ...page, body: "Changed." }],
    });
    const [proposed] = await stack.json("GET", `${base}/changes?status=proposed`);
    expect(proposed.revisions[0]).toMatchObject({ bodyBefore: "A job.", bodyAfter: "Changed." });

    await stack.json("POST", `${base}/changes/${proposed.change.id}/accept`);
    expect((await call(box.mcp, "kb_read", { projectId, slug: "export" })).page.body).toBe(
      "Changed.",
    );
    // The worker's page is the admin's page plus a change: reverting restores the admin's text.
    await stack.json("POST", `${base}/changes/${proposed.change.id}/revert`);
    expect((await call(box.mcp, "kb_read", { projectId, slug: "export" })).page.body).toBe(
      "A job.",
    );
    expect((await stack.json("GET", `${base}/log`)).map((e: any) => e.kind)).toEqual([
      "revert",
      "accept",
      "ingest",
      "edit",
    ]);
  });
});
