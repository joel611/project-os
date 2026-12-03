import { classifierReturning } from "@project-os/testing";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { fakeInbound } from "../../../packages/channel-discord/src/fake.ts";
import { forwardInbound } from "../../../packages/channel-discord/src/forward.ts";
import { type Stack, startStack } from "./stack.ts";

// The Knowledge Base maintainer (Cron each minute) files new Project Memory into pages, only for
// projects that turned it on. New pages land at once; the memory entries stay as they were.

let stack: Stack;
afterEach(() => stack.stop());

const writeMemory = async (projectId: string, content: string) => {
  const box = await stack.registerSharedWorker("box");
  await forwardInbound(
    stack.coordinator,
    fakeInbound({ channelId: "chan-1", userId: "u1", name: "Ada" }, "please add dark mode")!,
    fetch,
  );
  const [ticket] = await stack.json("GET", `/projects/${projectId}/tickets`);
  if (ticket.workerId !== box.workerId) {
    await stack.json("POST", `/tickets/${ticket.id}/assign`, { workerId: box.workerId });
  }
  await box.mcp.callTool({
    name: "project_memory_write",
    arguments: { projectId, ticketId: ticket.id, type: "decision", title: "Dark mode", content },
  });
};

const pages = (projectId: string) =>
  stack.json("GET", `/projects/${projectId}/knowledge/pages`) as Promise<
    Array<{ slug: string; body: string }>
  >;

describe("knowledge base maintainer", () => {
  it("does nothing until a project turns it on, then files memory into pages once", async () => {
    stack = await startStack({ classifier: classifierReturning("new_request") });
    const projectId = await stack.linkChannel("chan-1");
    await writeMemory(projectId, "Dark by default.");

    await stack.runKnowledge();
    expect(stack.wikiCalls.ingests).toHaveLength(0);

    await stack.json("PATCH", `/projects/${projectId}`, { knowledgeMaintain: true });
    await stack.runKnowledge();
    expect(stack.wikiCalls.ingests).toHaveLength(1);
    expect((await pages(projectId)).map((p) => [p.slug, p.body])).toEqual([
      ["dark-mode", "Dark by default."],
    ]);
    const memory = await stack.json("GET", `/projects/${projectId}/memory`);
    expect(memory).toHaveLength(1);
    expect(memory[0].content).toBe("Dark by default.");

    // Filed once: the next tick has nothing new to ingest.
    await stack.runKnowledge();
    expect(stack.wikiCalls.ingests).toHaveLength(1);
  });

  it("keeps the memory for the next tick when the model fails", async () => {
    stack = await startStack({
      classifier: classifierReturning("new_request"),
      failKnowledge: "model down",
    });
    const projectId = await stack.linkChannel("chan-1");
    await stack.json("PATCH", `/projects/${projectId}`, { knowledgeMaintain: true });
    await writeMemory(projectId, "Dark by default.");

    await expect(stack.runKnowledge()).resolves.toBeUndefined();
    expect(await pages(projectId)).toEqual([]);
  });
});
