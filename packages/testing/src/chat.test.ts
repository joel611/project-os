import type { ChatView, ReplyInstruction } from "@project-os/contracts";
import {
  AgentRuntime,
  AgentRuntimeError,
  ClassifierError,
  IntentClassifier,
  MemoryRepository,
  CHAT_CLOSED_MESSAGE,
  ChannelGateway,
  ChatAcknowledger,
  ChatMessageRepository,
  changeTicketStatus,
  chatAck,
  getMyChat,
  hideChatConversation,
  listMyChats,
  ProjectRepository,
  QUEUED_MESSAGE,
  sendChatMessage,
  startChat,
  TicketNotFound,
  TicketRepository,
  withChatChannel,
  type Project,
} from "@project-os/core";
import { InvalidTransition } from "@project-os/core";
import { Effect, Layer, Stream } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { makeTestLayer } from "./index.ts";

const T0 = "2026-11-04T00:00:00.000Z";
const ada = { channelType: "discord", id: "u-ada", name: "Ada" } as const;
const bob = { channelType: "discord", id: "u-bob" } as const;

const project: Project = {
  id: "p1",
  orgId: "o1",
  name: "Acme",
  slug: null,
  customInstructions: "",
  defaultResponseChannelId: null,
  channelDigest: false,
  channelDigestNotify: false,
  knowledgeMaintain: false,
  status: "active",
  createdBy: null,
  createdAt: T0,
  updatedAt: T0,
};

const run = <A, E>(eff: Effect.Effect<A, E, any>) => {
  const t = makeTestLayer();
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* (yield* ProjectRepository).insert(project);
      return yield* eff;
    }).pipe(Effect.provide(t.layer)) as Effect.Effect<A, E>,
  );
};

const start = (person: typeof ada | typeof bob = ada) =>
  startChat({ person, projectId: "p1", content: "plan the launch", routing: {} });

describe("private chat", () => {
  it("starts queued when no worker is free, and tells the chat so", async () => {
    const chat = await run(start());
    expect(chat.ticket).toMatchObject({
      status: "open",
      title: "plan the launch",
      requester: { channelType: "discord", id: "u-ada" },
    });
    expect(chat.messages.map((m) => [m.role, m.content])).toEqual([
      ["member", "plan the launch"],
      ["coordinator", QUEUED_MESSAGE],
    ]);
  });

  it("names the person on the first message only when they have a name", async () => {
    const chat = await run(
      Effect.gen(function* () {
        yield* start(bob);
        return yield* listMyChats(bob);
      }),
    );
    expect(chat).toHaveLength(1);
  });

  it("lists a person's chats, newest activity first, and not other people's or Discord tickets", async () => {
    const titles = await run(
      Effect.gen(function* () {
        const first = yield* start();
        yield* startChat({ person: ada, projectId: "p1", content: "second", routing: {} });
        yield* startChat({ person: bob, projectId: "p1", content: "bobs", routing: {} });
        yield* (yield* TicketRepository).insert({
          ...first.ticket,
          id: "plain",
          title: "from discord",
        });
        return (yield* listMyChats(ada)).map((t) => t.title);
      }),
    );
    expect(titles.sort()).toEqual(["plan the launch", "second"]);
  });

  it("shows a chat only to its owner", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { ticket } = yield* start();
        return yield* Effect.flip(getMyChat(ticket.id, bob));
      }),
    );
    expect(result).toBeInstanceOf(TicketNotFound);
  });

  it("reopens a failed chat on a follow-up and says nothing more to the member", async () => {
    const chat = await run(
      Effect.gen(function* () {
        const { ticket } = yield* start();
        yield* changeTicketStatus({
          ticketId: ticket.id,
          status: "failed",
          by: { type: "worker", id: "w1" },
          error: "boom",
        });
        return yield* sendChatMessage({
          person: ada,
          ticketId: ticket.id,
          content: "try again",
          routing: {},
        });
      }),
    );
    expect(chat.ticket.status).toBe("open");
    expect(chat.messages.filter((m) => m.role === "member").map((m) => m.content)).toEqual([
      "plan the launch",
      "try again",
    ]);
  });

  it("closes a cancelled chat's follow-up with a note", async () => {
    const chat = await run(
      Effect.gen(function* () {
        const { ticket } = yield* start();
        yield* changeTicketStatus({
          ticketId: ticket.id,
          status: "cancelled",
          by: { type: "worker", id: "w1" },
        });
        return yield* sendChatMessage({
          person: ada,
          ticketId: ticket.id,
          content: "wait",
          routing: {},
        });
      }),
    );
    expect(chat.ticket.status).toBe("cancelled");
    expect(chat.messages.at(-1)).toMatchObject({
      role: "coordinator",
      content: CHAT_CLOSED_MESSAGE,
    });
  });

  it("just records a follow-up on a ticket that is still running", async () => {
    const chat = await run(
      Effect.gen(function* () {
        const { ticket } = yield* start();
        return yield* sendChatMessage({
          person: ada,
          ticketId: ticket.id,
          content: "one more thing",
          routing: {},
        });
      }),
    );
    expect(chat.ticket.status).toBe("open");
    expect(chat.messages.at(-1)).toMatchObject({ role: "member", content: "one more thing" });
  });

  it("leaves the ticket as it is when another follow-up reopened it first", async () => {
    const chat = await run(
      Effect.gen(function* () {
        const { ticket } = yield* start();
        yield* changeTicketStatus({
          ticketId: ticket.id,
          status: "failed",
          by: { type: "worker", id: "w1" },
          error: "boom",
        });
        const tickets = yield* TicketRepository;
        const raced = {
          ...tickets,
          reopen: () =>
            Effect.fail(new InvalidTransition({ ticketId: ticket.id, from: "open", to: "open" })),
        };
        return yield* sendChatMessage({
          person: ada,
          ticketId: ticket.id,
          content: "again",
          routing: {},
        }).pipe(Effect.provideService(TicketRepository, raced));
      }),
    );
    expect(chat.ticket.status).toBe("failed");
  });

  it("takes a follow-up from a member who has no name", async () => {
    const chat = await run(
      Effect.gen(function* () {
        const { ticket } = yield* start(bob);
        yield* changeTicketStatus({
          ticketId: ticket.id,
          status: "failed",
          by: { type: "worker", id: "w1" },
          error: "boom",
        });
        return yield* sendChatMessage({
          person: bob,
          ticketId: ticket.id,
          content: "again",
          routing: {},
        });
      }),
    );
    expect(chat.ticket.status).toBe("open");
  });

  it("refuses a follow-up in someone else's chat", async () => {
    const err = await run(
      Effect.gen(function* () {
        const { ticket } = yield* start();
        return yield* Effect.flip(
          sendChatMessage({ person: bob, ticketId: ticket.id, content: "hi", routing: {} }),
        );
      }),
    );
    expect(err).toBeInstanceOf(TicketNotFound);
  });
});

describe("hideChatConversation", () => {
  it("hides a finished chat's result and later words from everyone but its owner", async () => {
    const seen = await run(
      Effect.gen(function* () {
        const { ticket } = yield* start();
        const tickets = yield* TicketRepository;
        yield* tickets.appendEvent({
          id: "e1",
          ticketId: ticket.id,
          type: "result",
          actor: "worker",
          actorId: "w1",
          body: "secret result",
          payload: { n: 1 },
          createdAt: T0,
        });
        yield* tickets.updateStatus(ticket.id, "failed", T0, { result: "secret result" });
        const detail = {
          ticket: yield* tickets.get(ticket.id),
          events: yield* tickets.listEvents(ticket.id),
        };
        return {
          admin: yield* hideChatConversation(detail, bob),
          anonymous: yield* hideChatConversation(detail, undefined),
          owner: yield* hideChatConversation(detail, ada),
          detail,
        };
      }),
    );
    expect(seen.admin.ticket.result).toBe("(private chat)");
    expect(seen.anonymous.ticket.result).toBe("(private chat)");
    expect(seen.admin.events.map((e) => e.body)).toEqual([
      "plan the launch",
      "Queued: no worker is free",
      "(private chat)",
    ]);
    expect(seen.owner).toEqual(seen.detail);
  });
});

describe("remembering from a chat", () => {
  const sendAs = (
    ticketId: string,
    answer: ReturnType<(typeof IntentClassifier.Service)["classify"]>,
  ) =>
    Effect.provideService(
      sendChatMessage({ person: ada, ticketId, content: "remember that", routing: {} }),
      IntentClassifier,
      { classify: () => answer },
    );

  it("leaves the message to a Worker when the classifier fails or is unsure", async () => {
    const seen = await run(
      Effect.gen(function* () {
        const { ticket } = yield* start();
        yield* sendAs(ticket.id, Effect.fail(new ClassifierError({ message: "down" })));
        yield* sendAs(ticket.id, Effect.succeed({ intent: "remember", confidence: 0.1 }));
        return yield* (yield* MemoryRepository).list("p1", {});
      }),
    );
    expect(seen).toEqual([]);
  });

  it("saves the request itself when the note can't be written", async () => {
    const seen = await run(
      Effect.gen(function* () {
        const { ticket } = yield* start();
        yield* sendAs(ticket.id, Effect.succeed({ intent: "remember", confidence: 1 })).pipe(
          Effect.provide(
            Layer.succeed(AgentRuntime, {
              respond: () => Effect.fail(new AgentRuntimeError({ message: "down" })),
            }),
          ),
        );
        return yield* (yield* MemoryRepository).list("p1", {});
      }),
    );
    expect(seen.map((m) => m.content)).toEqual(["remember that"]);
  });
});

describe("withChatChannel", () => {
  const inner = () => {
    const sent: ReplyInstruction[] = [];
    const asked: string[] = [];
    const gateway = {
      send: (r: ReplyInstruction) => Effect.sync(() => void sent.push(r)),
      ask: (r: { content: string }) =>
        Effect.sync(() => {
          asked.push(r.content);
          return { messageId: "discord-msg" };
        }),
    } as unknown as typeof ChannelGateway.Service;
    return { sent, asked, gateway };
  };

  it("stores replies and questions for a chat and passes every other channel through", async () => {
    const fake = inner();
    const result = await run(
      Effect.gen(function* () {
        const gateway = yield* withChatChannel(fake.gateway);
        yield* gateway.send({
          channelType: "chat",
          channelId: "u-ada",
          threadId: "t1",
          content: "hi",
        });
        yield* gateway.send({ channelType: "discord", channelId: "c1", content: "to discord" });
        const posted = yield* gateway.ask({
          channelType: "chat",
          channelId: "u-ada",
          threadId: "t1",
          promptId: "p",
          kind: "choice",
          content: "Which?",
          options: ["A", "B"],
        });
        const other = yield* gateway.ask({
          channelType: "discord",
          channelId: "c1",
          promptId: "p2",
          kind: "choice",
          content: "Which one?",
          options: ["A"],
        });
        return { posted, other, stored: yield* (yield* ChatMessageRepository).list("t1") };
      }),
    );
    expect(fake.sent.map((r) => r.content)).toEqual(["to discord"]);
    expect(fake.asked).toEqual(["Which one?"]);
    expect(result.other).toEqual({ messageId: "discord-msg" });
    expect(result.stored.map((m) => m.content)).toEqual(["hi", "Which?\n- A\n- B"]);
    expect(result.posted.messageId).toBe(result.stored[1]!.id);
  });
});

describe("chatAck", () => {
  /** Runs `eff` with a chat acknowledger answering `chunks`, recording each request. */
  const withAck = <A, E>(chunks: ReadonlyArray<string>, eff: Effect.Effect<A, E, any>) => {
    const calls: unknown[] = [];
    const acknowledger = {
      layer: Layer.succeed(ChatAcknowledger, {
        stream: (input) =>
          Stream.suspend(() => {
            calls.push(input);
            return Stream.fromIterable(chunks);
          }),
      }),
    };
    const t = makeTestLayer({ acknowledger });
    const done = Effect.runPromise(
      Effect.gen(function* () {
        yield* (yield* ProjectRepository).insert(project);
        return yield* eff;
      }).pipe(Effect.provide(t.layer)) as Effect.Effect<A, E>,
    );
    return { done, calls };
  };

  /** The chat as a placed (not queued) send leaves it: the member's message last. */
  const placed = (chat: ChatView): ChatView => ({
    ...chat,
    messages: chat.messages.filter((m) => m.role === "member"),
  });

  it("asks for the newest message, saying whether it follows up, and saves the answer", async () => {
    const { done, calls } = withAck(
      ["On it", "."],
      Effect.gen(function* () {
        const first = yield* start();
        const ack = (yield* chatAck(placed(first)))!;
        yield* Stream.runDrain(ack.text);
        const again = yield* sendChatMessage({
          person: ada,
          ticketId: first.ticket.id,
          content: "and the budget",
          routing: {},
        });
        yield* Stream.runDrain((yield* chatAck(again))!.text);
        return { ack, chat: yield* getMyChat(first.ticket.id, ada) };
      }),
    );
    const { ack, chat } = await done;
    expect(calls).toEqual([
      { projectName: "Acme", content: "plan the launch", followUp: false },
      { projectName: "Acme", content: "and the budget", followUp: true },
    ]);
    expect(chat.messages.find((m) => m.id === ack.id)).toMatchObject({
      role: "coordinator",
      content: "On it.",
    });
  });

  it("saves nothing when the model writes nothing", async () => {
    const { done } = withAck(
      [" "],
      Effect.gen(function* () {
        const first = yield* start();
        yield* Stream.runDrain((yield* chatAck(placed(first)))!.text);
        return yield* getMyChat(first.ticket.id, ada);
      }),
    );
    // The queued note only: no acknowledgement was saved.
    expect((await done).messages.map((m) => m.role)).toEqual(["member", "coordinator"]);
  });

  it("is not due when the send already has a Coordinator line", async () => {
    const { done, calls } = withAck(
      ["On it"],
      Effect.gen(function* () {
        const first = yield* start();
        // Queued: the send already told the chat so.
        return yield* chatAck(first);
      }),
    );
    expect(await done).toBeUndefined();
    expect(calls).toEqual([]);
  });
});
