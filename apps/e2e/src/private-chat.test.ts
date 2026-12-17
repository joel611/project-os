import { Database } from "bun:sqlite";
import { IntentClassifier } from "@project-os/core";
import { makeChatAcknowledgerFake } from "@project-os/testing";
import {
  parseJsonEventStream,
  readUIMessageStream,
  type UIMessage,
  type UIMessageChunk,
  uiMessageChunkSchema,
} from "ai";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { forwardCommand } from "../../../packages/channel-discord/src/commands.ts";
import { fakeCommand, type FakeSpeaker } from "../../../packages/channel-discord/src/fake.ts";
import { browse } from "./browse.ts";
import { type Stack, startStack } from "./stack.ts";

// A member's private chat: the dashboard (signed in with the Google account linked from Discord)
// starts a chat about a project, a Worker does the work, and everything the Coordinator says
// comes back into the chat. Nothing is posted to the project's Discord channel, and nobody else
// can read the chat, over HTTP or the SSE stream.

const CHANNEL = "chan-1";
const ada: FakeSpeaker = { channelId: CHANNEL, userId: "u-ada", name: "Ada" };
const bob: FakeSpeaker = { channelId: CHANNEL, userId: "u-bob", name: "Bob" };

const classifier = Layer.succeed(IntentClassifier, {
  classify: ({ content }) =>
    Effect.succeed({
      intent: content.startsWith("remember") ? "remember" : "new_request",
      confidence: 1,
    }),
});

let stack: Stack;
let projectId: string;
let workerId: string;
let secret: string;

beforeEach(async () => {
  stack = await startStack({ classifier, connections: true, allowedEmails: ["boss@example.com"] });
  ({ workerId, secret } = await stack.registerSharedWorker());
  projectId = await stack.linkChannel(CHANNEL);
});
afterEach(() => stack.stop());

const slash = (who: FakeSpeaker, name: string) =>
  forwardCommand(stack.coordinator, fakeCommand(who, name, {})!, fetch);

/** A dashboard session from "Sign in with Google" as that account. */
const signInWithGoogle = async (sub: string, email: string) => {
  stack.oauth!.sub = sub;
  stack.oauth!.email = email;
  const landed = new URL((await browse(`${stack.url}/sign-in/google`)).url);
  const verified = await fetch(`${stack.url}/api/auth/one-time-token/verify`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: landed.searchParams.get("ott") }),
  });
  return verified.headers.get("set-auth-token")!;
};

/** Links `who` to that Google account from Discord (`/dashboard`). */
const link = async (who: FakeSpeaker, sub: string, email: string) => {
  stack.oauth!.sub = sub;
  stack.oauth!.email = email;
  const first = await slash(who, "dashboard");
  const url = /(http:\/\/\S+\/connect\/\S+)/.exec(first.content)?.[1];
  expect(url, first.content).toBeDefined();
  await browse(url!, undefined, "POST");
};

const signInAs = async (who: FakeSpeaker, sub: string, email: string) => {
  await link(who, sub, email);
  return signInWithGoogle(sub, email);
};

const call = async (token: string, method: string, path: string, body?: unknown) => {
  const res = await fetch(`${stack.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};

/** The assigned ticket, worked through to `completed` the way a Worker session does. */
const workTicket = async (result: string) => {
  const mcp = await stack.worker(secret);
  const tool = async (name: string, args: Record<string, unknown>) => {
    const res = (await mcp.callTool({ name, arguments: args })) as {
      isError?: boolean;
      structuredContent?: any;
    };
    expect(res.isError, `${name} failed`).toBeFalsy();
    return res.structuredContent;
  };
  const { tickets } = await tool("ticket_list_assigned", { workerId });
  const ticketId = tickets[0].id as string;
  await tool("ticket_claim", { ticketId, workerId });
  await tool("ticket_append_event", {
    ticketId,
    type: "result",
    actor: "worker",
    actorId: workerId,
    body: result,
  });
  await tool("ticket_update_status", { ticketId, status: "completed" });
  return ticketId;
};

/** Reads an SSE response until `until` returns true for the frames so far. */
const readStream = async (token: string, path: string, until: (frames: string[]) => boolean) => {
  const controller = new AbortController();
  const res = await fetch(`${stack.url}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: controller.signal,
  });
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const frames = () => text.split("\n\n").filter((f) => f.startsWith("event:"));
  const deadline = Date.now() + 10_000;
  while (!until(frames()) && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  controller.abort();
  return frames();
};

/** POSTs a chat send asking for the streamed answer. */
const postStreaming = (token: string, path: string, body: unknown) =>
  fetch(`${stack.url}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

/** Sends asking for the streamed answer and reads it to its end, as its parsed chunks. */
const sendStreaming = async (token: string, path: string, body: unknown) => {
  const res = await postStreaming(token, path, body);
  expect(res.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
  const lines = (await res.text())
    .split("\n\n")
    .filter((f) => f !== "")
    .map((f) => f.slice("data: ".length));
  expect(lines.at(-1)).toBe("[DONE]");
  return { status: res.status, chunks: lines.slice(0, -1).map((l) => JSON.parse(l) as any) };
};

const deltas = (chunks: ReadonlyArray<{ type: string; delta?: string }>) =>
  chunks
    .filter((c) => c.type === "text-delta")
    .map((c) => c.delta)
    .join("");

describe("a send's streamed answer", () => {
  it("streams the Coordinator's acknowledgement and saves it once", async () => {
    const op = stack.operatorToken;
    const started = await sendStreaming(op, "/me/chats", {
      projectId,
      content: "digest this email",
    });
    expect(started.status).toBe(201);
    const [routed, ...rest] = started.chunks;
    expect(routed.type).toBe("data-chat");
    expect(routed.data.messages.map((m: any) => m.role)).toEqual(["member"]);
    const ackId = rest[0].messageId as string;
    expect(rest.slice(0, 2)).toEqual([
      { type: "start", messageId: ackId },
      { type: "text-start", id: ackId },
    ]);
    expect(rest.filter((c) => c.type === "text-delta").every((c) => c.id === ackId)).toBe(true);
    expect(deltas(rest)).toBe("On it: digest this email");
    expect(rest.filter((c) => c.type === "text-delta").length).toBeGreaterThan(1);
    expect(rest.slice(-3).map((c) => c.type)).toEqual(["text-end", "data-chat", "finish"]);
    expect(rest.at(-2).data.messages.at(-1)).toMatchObject({
      id: ackId,
      role: "coordinator",
      content: "On it: digest this email",
    });

    // A follow-up keeps the page's own id for the member's message.
    const ticketId = routed.data.ticket.id as string;
    const id = crypto.randomUUID();
    const followed = await sendStreaming(op, `/me/chats/${ticketId}/messages`, {
      content: "and the attachment",
      id,
    });
    expect(followed.chunks[0].data.messages.at(-1)).toMatchObject({ id, role: "member" });
    expect(deltas(followed.chunks)).toBe("On it: and the attachment");

    const chat = await call(op, "GET", `/me/chats/${ticketId}`);
    expect(chat.body.messages.map((m: any) => [m.role, m.content])).toEqual([
      ["member", "digest this email"],
      ["coordinator", "On it: digest this email"],
      ["member", "and the attachment"],
      ["coordinator", "On it: and the attachment"],
    ]);
  });

  it("reads as an AI SDK UI message stream", async () => {
    const res = await postStreaming(stack.operatorToken, "/me/chats", {
      projectId,
      content: "summarise the thread",
    });
    const parsed = parseJsonEventStream({ stream: res.body!, schema: uiMessageChunkSchema() });
    const stream = parsed.pipeThrough(
      new TransformStream<{ success: boolean; value?: unknown; error?: unknown }, UIMessageChunk>({
        transform(result, controller) {
          if (!result.success) throw result.error;
          controller.enqueue(result.value as UIMessageChunk);
        },
      }),
    );
    let message: UIMessage | undefined;
    for await (const m of readUIMessageStream({ stream, terminateOnError: true })) message = m;
    expect(message!.role).toBe("assistant");
    expect(message!.parts).toContainEqual(
      expect.objectContaining({ type: "text", text: "On it: summarise the thread", state: "done" }),
    );
    expect(message!.parts.filter((p) => p.type === "data-chat")).not.toHaveLength(0);
  });

  it("sends no acknowledgement when the send already answered", async () => {
    const op = stack.operatorToken;
    const { chunks } = await sendStreaming(op, "/me/chats", {
      projectId,
      content: "remember we deploy on Fridays",
    });
    expect(chunks.map((c) => c.type)).toEqual(["data-chat", "finish"]);
    expect(chunks[0].data.messages.map((m: any) => m.role)).toEqual(["member", "coordinator"]);
  });

  it("refuses a message id that is not a UUID", async () => {
    const op = stack.operatorToken;
    const { body } = await call(op, "POST", "/me/chats", { projectId, content: "first" });
    const res = await call(op, "POST", `/me/chats/${body.ticket.id}/messages`, {
      content: "again",
      id: "not-a-uuid",
    });
    expect(res.status).toBe(400);
  });

  it("keeps the send when the model fails, with no acknowledgement saved", async () => {
    stack.stop();
    stack = await startStack({
      classifier,
      acknowledger: makeChatAcknowledgerFake({ fail: "rate limited" }),
    });
    await stack.registerSharedWorker();
    projectId = await stack.linkChannel(CHANNEL);
    const op = stack.operatorToken;

    const { status, chunks } = await sendStreaming(op, "/me/chats", { projectId, content: "go" });
    expect(status).toBe(201);
    expect(chunks.map((c) => c.type)).toEqual([
      "data-chat",
      "start",
      "text-start",
      "text-delta",
      "text-end",
      "data-chat",
      "finish",
    ]);
    const ticketId = chunks[0].data.ticket.id as string;
    expect(chunks.at(-2).data.messages.map((m: any) => m.role)).toEqual(["member"]);

    const json = await call(op, "POST", `/me/chats/${ticketId}/messages`, { content: "again" });
    expect(json.status).toBe(200);
    expect(json.body.messages.map((m: any) => m.role)).toEqual(["member", "member"]);
  });
});

describe("private chat", () => {
  it("runs a chat to a result without touching the project's Discord channel", async () => {
    const token = await signInAs(ada, "google-ada", "ada@example.com");

    const projects = await call(token, "GET", "/me/projects");
    expect(projects.body.projects.map((p: { id: string }) => p.id)).toEqual([projectId]);

    const started = await call(token, "POST", "/me/chats", {
      projectId,
      content: "draft a summary of the Q4 plan",
    });
    expect(started.status).toBe(201);
    // The JSON answer waits for the Coordinator's acknowledgement and includes it.
    expect(
      started.body.messages.map((m: { role: string; content: string }) => [m.role, m.content]),
    ).toEqual([
      ["member", "draft a summary of the Q4 plan"],
      ["coordinator", "On it: draft a summary of the Q4 plan"],
    ]);
    const ticketId = started.body.ticket.id as string;
    expect(started.body.ticket.requester).toEqual({ channelType: "discord", id: "u-ada" });

    const stream = readStream(token, `/me/chats/${ticketId}/stream`, (frames) =>
      frames.some((f) => f.startsWith("event: message") && f.includes("Q4 summary")),
    );
    // One quiet poll first, then the work lands.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await workTicket("Q4 summary: ship the beta");
    const frames = await stream;
    expect(frames[0]).toMatch(/^event: snapshot/);
    expect(frames.some((f) => f.startsWith("event: status"))).toBe(true);

    const chat = await call(token, "GET", `/me/chats/${ticketId}`);
    expect(chat.body.ticket.status).toBe("completed");
    const reply = chat.body.messages.at(-1);
    expect(reply.role).toBe("coordinator");
    expect(reply.content).toContain("Q4 summary");

    // Nothing reached Discord: no thread, no notice, no reply in the project channel.
    expect(stack.createdThreads).toEqual([]);
    expect(stack.posted).toEqual([]);

    expect((await call(token, "GET", "/me/chats")).body.chats.map((t: any) => t.id)).toEqual([
      ticketId,
    ]);
  });

  it("reopens a finished chat when the member writes again", async () => {
    const token = await signInAs(ada, "google-ada", "ada@example.com");
    const { body } = await call(token, "POST", "/me/chats", { projectId, content: "first job" });
    const ticketId = body.ticket.id as string;
    await workTicket("done once");

    const again = await call(token, "POST", `/me/chats/${ticketId}/messages`, {
      content: "also add a table",
    });
    expect(again.status).toBe(200);
    expect(again.body.ticket.status).not.toBe("completed");
    expect(again.body.messages.filter((m: any) => m.role === "member")).toHaveLength(2);
    expect(stack.posted).toEqual([]);
  });

  it("lets a password admin with no linked Discord account chat as themselves", async () => {
    const op = stack.operatorToken;
    const started = await call(op, "POST", "/me/chats", { projectId, content: "admin question" });
    expect(started.status).toBe(201);
    const ticketId = started.body.ticket.id as string;
    await workTicket("admin answer");

    const chat = await call(op, "GET", `/me/chats/${ticketId}`);
    expect(chat.body.messages.map((m: any) => m.role)).toEqual([
      "member",
      "coordinator",
      "coordinator",
    ]);
    expect((await call(op, "GET", "/me/chats")).body.chats.map((t: any) => t.id)).toEqual([
      ticketId,
    ]);
    // Their own chat is not hidden from them as it is from other admins.
    expect(JSON.stringify((await call(op, "GET", `/tickets/${ticketId}`)).body)).toContain(
      "admin answer",
    );
    expect(stack.posted).toEqual([]);

    const token = await signInAs(ada, "google-ada", "ada@example.com");
    expect((await call(token, "GET", `/me/chats/${ticketId}`)).status).toBe(404);
  });

  it("keeps an admin's chats when they link their Discord account afterwards", async () => {
    const boss = await signInWithGoogle("google-boss", "boss@example.com");
    const started = await call(boss, "POST", "/me/chats", { projectId, content: "before link" });
    expect(started.status).toBe(201);
    const ticketId = started.body.ticket.id as string;
    await workTicket("first answer");

    await link(ada, "google-boss", "boss@example.com");

    expect((await call(boss, "GET", "/me")).body.person?.id ?? "u-ada").toBe("u-ada");
    expect((await call(boss, "GET", "/me/chats")).body.chats.map((t: any) => t.id)).toEqual([
      ticketId,
    ]);
    const again = await call(boss, "POST", `/me/chats/${ticketId}/messages`, {
      content: "after link",
    });
    expect(again.status).toBe(200);
    expect(JSON.stringify((await call(boss, "GET", `/tickets/${ticketId}`)).body)).toContain(
      "first answer",
    );
    // Once, though both of their identities are involved in it now.
    expect((await call(boss, "GET", "/me/chats")).body.chats).toHaveLength(1);
  });

  it("saves to project memory from a chat with no Worker", async () => {
    const op = stack.operatorToken;
    const memory = async () =>
      (await call(op, "GET", `/projects/${projectId}/memory`)).body as Array<{ content: string }>;

    const started = await call(op, "POST", "/me/chats", {
      projectId,
      content: "remember that renewals are in May",
    });
    expect(started.status).toBe(201);
    expect(started.body.ticket.status).toBe("completed");
    expect(started.body.messages.at(-1).content).toContain("saved");
    expect((await memory()).map((m) => m.content)).toEqual(["remember that renewals are in May"]);

    // In a chat already under way, the note is written from the conversation.
    const ticketId = started.body.ticket.id as string;
    const again = await call(op, "POST", `/me/chats/${ticketId}/messages`, {
      content: "remember that too",
    });
    expect(again.body.ticket.status).toBe("completed");
    expect((await memory()).some((m) => m.content.includes("renewals are in May"))).toBe(true);
    expect(await memory()).toHaveLength(2);

    // A real task in the same chat still goes to a Worker.
    const task = await call(op, "POST", `/me/chats/${ticketId}/messages`, {
      content: "draft the renewal mail",
    });
    expect(task.body.ticket.status).not.toBe("completed");
    await workTicket("drafted");
    expect(stack.posted).toEqual([]);
  });

  it("turns away bodies that don't fit", async () => {
    const token = await signInAs(ada, "google-ada", "ada@example.com");
    expect((await call(token, "POST", "/me/chats", { projectId })).status).toBe(400);
    const { body } = await call(token, "POST", "/me/chats", { projectId, content: "ok" });
    expect((await call(token, "POST", `/me/chats/${body.ticket.id}/messages`, {})).status).toBe(
      400,
    );
  });

  it("ends the stream when the Coordinator can no longer read the chat", async () => {
    const token = await signInAs(ada, "google-ada", "ada@example.com");
    const { body } = await call(token, "POST", "/me/chats", { projectId, content: "x" });
    const res = await fetch(`${stack.url}/me/chats/${body.ticket.id}/stream`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const reader = res.body!.getReader();
    await reader.read();
    // The database goes away: the next read fails and the stream closes instead of hanging.
    const db = new Database(stack.dbPath);
    db.run("DROP TABLE chat_messages");
    db.close();
    let closed = false;
    for (let i = 0; i < 20 && !closed; i++) closed = (await reader.read()).done;
    expect(closed).toBe(true);
  });

  it("hides a chat's conversation from an admin who reads its ticket", async () => {
    const adas = await signInAs(ada, "google-ada", "ada@example.com");
    const { body } = await call(adas, "POST", "/me/chats", { projectId, content: "renewal terms" });
    const ticketId = body.ticket.id as string;
    await workTicket("we pay 12k a year");

    // An Operator (service token) sees that the work exists and what was first asked, nothing after.
    const done = await call(stack.operatorToken, "GET", `/tickets/${ticketId}`);
    expect(done.status).toBe(200);
    expect(done.body.ticket.inputSummary).toBe("renewal terms");
    expect(JSON.stringify(done.body)).not.toContain("12k");

    await call(adas, "POST", `/me/chats/${ticketId}/messages`, { content: "private follow-up" });
    const admin = await call(stack.operatorToken, "GET", `/tickets/${ticketId}`);
    const bodies = admin.body.events.map((e: { body: string }) => e.body).join("|");
    expect(bodies).toContain("renewal terms");
    expect(bodies).not.toContain("12k");
    expect(bodies).not.toContain("private follow-up");

    // Nor through the activity feed, the project's ticket list or a session transcript.
    await call(secret, "POST", `/tickets/${ticketId}/runs`, {
      runId: "run-aaaaaaaa",
      seq: 0,
      agent: "claude",
      events: [{ at: new Date().toISOString(), type: "output", text: "we pay 12k" }],
    });
    for (const path of [
      "/activity?since=2000-01-01T00:00:00Z",
      `/projects/${projectId}/tickets`,
      `/tickets/${ticketId}/runs/run-aaaaaaaa`,
    ]) {
      const seen = await call(stack.operatorToken, "GET", path);
      expect(seen.status, path).toBe(200);
      expect(JSON.stringify(seen.body), path).not.toMatch(/12k|private follow-up/);
    }
    const run = await call(adas, "GET", `/tickets/${ticketId}/runs/run-aaaaaaaa`);
    expect(run.body.events.map((e: { text: string }) => e.text)).toEqual(["we pay 12k"]);

    // The owner sees all of it.
    const own = await call(adas, "GET", `/tickets/${ticketId}`);
    const ownBodies = own.body.events.map((e: { body: string }) => e.body).join("|");
    expect(ownBodies).toContain("12k");
    expect(ownBodies).toContain("private follow-up");
  });

  it("keeps a chat private to its owner", async () => {
    const adas = await signInAs(ada, "google-ada", "ada@example.com");
    const { body } = await call(adas, "POST", "/me/chats", { projectId, content: "secret plan" });
    const ticketId = body.ticket.id as string;

    const bobs = await signInAs(bob, "google-bob", "bob@example.com");
    expect((await call(bobs, "GET", `/me/chats/${ticketId}`)).status).toBe(404);
    expect(
      (await call(bobs, "POST", `/me/chats/${ticketId}/messages`, { content: "hi" })).status,
    ).toBe(404);
    expect((await call(bobs, "GET", `/me/chats/${ticketId}/stream`)).status).toBe(404);
    expect((await call(bobs, "GET", "/me/chats")).body.chats).toEqual([]);
  });
});
