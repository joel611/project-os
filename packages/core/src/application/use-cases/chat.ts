import type {
  ChatMessage,
  ChatRole,
  ChatView,
  InboundMessage,
  TicketEventType,
} from "@project-os/contracts";
import { Effect, Stream } from "effect";
import {
  canReopen,
  isTerminal,
  type Ticket,
  type TicketEvent,
  TicketNotFound,
} from "../../domain/index.ts";
import {
  AgentRuntime,
  ChannelGateway,
  ChatAcknowledger,
  ChatMessageRepository,
  IntentClassifier,
  Clock,
  IdGenerator,
  type Person,
  ProjectRepository,
  TicketRepository,
} from "../ports/index.ts";
import { writeMemory } from "./memory.ts";
import { type PlacementRouting, placeOrQueue } from "./placement.ts";
import { SIDEKICK_WORKER_ID } from "./sidekick.ts";
import {
  announceReopened,
  finishSidekickTicket,
  openTicket,
  QUEUED_MESSAGE,
  receiveFollowUp,
  reopenTicket,
} from "./ticket-lifecycle.ts";
import { nowIso } from "./tickets.ts";

/**
 * A private chat is a Ticket whose thread lives in the dashboard: the thread row has channel
 * type `chat`, the owner's id as channel id and the ticket id as thread id. Replies reach the
 * chat through `withChatChannel`, never the project's Discord channel.
 */
const TITLE_MAX = 80;
export const CHAT_CLOSED_MESSAGE =
  "This chat's ticket was cancelled. Start a new chat for new work.";

/** Saves a message; `id` is the page's own id for it, when it sent one. */
const append = (ticketId: string, role: ChatRole, content: string, id?: string) =>
  Effect.gen(function* () {
    const chats = yield* ChatMessageRepository;
    id ??= yield* Effect.flatMap(IdGenerator, (g) => g.next);
    const createdAt = yield* nowIso;
    const message: ChatMessage = { id, ticketId, role, content, createdAt };
    yield* chats.append(message);
    return message;
  });

/**
 * Who reads a chat: their channel person, plus their dashboard sign-in. A chat started before
 * that sign-in was linked to Discord is filed under the sign-in, so both own it.
 */
export type ChatReader = Person & { readonly userId?: string | undefined };

const owns = (reader: ChatReader, ownerId: string) =>
  ownerId === reader.id || ownerId === reader.userId;

/** True when the ticket's thread is a chat owned by `person`. */
const ownsChat = (ticketId: string, person: ChatReader) =>
  Effect.map(
    Effect.flatMap(TicketRepository, (t) => t.findThread(ticketId)),
    (thread) => thread?.channelType === "chat" && owns(person, thread.channelId),
  );

/**
 * The chat on `ticketId`, only for its owner: `TicketNotFound` for anyone else, so a chat
 * can't be told from a missing ticket.
 */
export const getMyChat = (ticketId: string, person: ChatReader) =>
  Effect.gen(function* () {
    const tickets = yield* TicketRepository;
    if (!(yield* ownsChat(ticketId, person))) return yield* new TicketNotFound({ ticketId });
    const ticket = yield* tickets.get(ticketId);
    const messages = yield* (yield* ChatMessageRepository).list(ticketId);
    return { ticket, messages };
  });

/** The tickets of `person`'s chats, most recently active first. */
export const listMyChats = (person: ChatReader) =>
  Effect.gen(function* () {
    const tickets = yield* TicketRepository;
    const mine = new Map<string, Ticket>();
    const identities: Person[] = [person];
    if (person.userId !== undefined) identities.push({ channelType: "chat", id: person.userId });
    for (const identity of identities) {
      for (const ticket of yield* tickets.listInvolving(identity)) mine.set(ticket.id, ticket);
    }
    const chats: Ticket[] = [];
    for (const ticket of mine.values()) if (yield* ownsChat(ticket.id, person)) chats.push(ticket);
    return chats.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
  });

type ChatRouting = PlacementRouting & { readonly confidenceThreshold?: number | undefined };

/**
 * Whether a message only asks to remember something, which the Coordinator does itself, as on
 * Discord. A classifier that fails leaves the message to a Worker.
 */
const asksToRemember = (content: string, projectContext: string, routing: ChatRouting) =>
  Effect.flatMap(IntentClassifier, (classifier) =>
    classifier.classify({ content, projectContext }),
  ).pipe(
    Effect.map(
      (r) => r.intent === "remember" && r.confidence >= (routing.confidenceThreshold ?? 0.5),
    ),
    Effect.orElseSucceed(() => false),
  );

/**
 * Saves what a chat asked to be remembered to the project's memory, and says what was saved.
 * "Remember that" says nothing by itself, so after the first message the note is written from
 * the conversation.
 */
const rememberFromChat = (input: {
  readonly ticket: { readonly id: string; readonly projectId: string };
  readonly person: Person;
  readonly content: string;
}) =>
  Effect.gen(function* () {
    const { ticket, person, content } = input;
    const messages = yield* (yield* ChatMessageRepository).list(ticket.id);
    const note =
      messages.length <= 1
        ? content
        : yield* (yield* AgentRuntime)
            .respond({
              sessionId: `chat:${ticket.id}`,
              requestId: messages.at(-1)!.id,
              prompt: [
                "Write the note to save to the project's memory, as the last message asks. Reply with the note only.",
                ...messages.map((m) => `${m.role}: ${m.content}`),
              ].join("\n"),
            })
            .pipe(Effect.orElseSucceed(() => content));
    yield* writeMemory({
      projectId: ticket.projectId,
      ticketId: ticket.id,
      type: "manual",
      title: note.slice(0, TITLE_MAX),
      content: note,
      sourceMetadata: { sender: { id: person.id }, channelType: "chat" },
    });
    return `I saved this to the project memory:\n${note}`;
  });

/**
 * Starts a private chat about work in `projectId`: one Ticket asked for by `person`, with no
 * Discord thread and no channel notice. Their message is the ticket's request.
 */
export const startChat = (input: {
  readonly person: Person & { readonly name?: string | null | undefined };
  readonly projectId: string;
  readonly content: string;
  readonly routing: ChatRouting;
}) =>
  Effect.gen(function* () {
    const { person, content } = input;
    const project = yield* (yield* ProjectRepository).get(input.projectId);
    const tickets = yield* TicketRepository;
    const ids = yield* IdGenerator;
    const at = yield* nowIso;
    const ticketId = yield* ids.next;
    const requester = { channelType: person.channelType, id: person.id };
    const remember = yield* asksToRemember(content, project.name, input.routing);
    const message: InboundMessage = {
      channelType: "chat",
      externalId: ticketId,
      channelId: person.id,
      threadId: ticketId,
      sender: { id: person.id, ...(person.name ? { name: person.name } : {}) },
      content,
      raw: null,
      receivedAt: at,
    };
    yield* openTicket({
      ticket: {
        id: ticketId,
        projectId: project.id,
        status: "open",
        title: content.slice(0, TITLE_MAX),
        intent: remember ? "remember" : "new_request",
        inputSummary: content,
        priority: null,
        workerType: null,
        workerId: null,
        taskTypeId: null,
        requester,
        result: null,
        error: null,
        createdAt: at,
        assignedAt: null,
        startedAt: null,
        lastActivityAt: at,
        completedAt: null,
        updatedAt: at,
      },
      message,
      copyFiles: false,
      by: { type: "person", id: person.id, name: person.name ?? null },
    });
    yield* tickets.linkThread({
      ticketId,
      channelType: "chat",
      channelId: person.id,
      threadId: ticketId,
      createdAt: at,
    });
    yield* append(ticketId, "member", content);
    if (remember) {
      yield* placeOrQueue({
        ticketId,
        requester,
        executor: "sidekick",
        routing: input.routing,
        at,
      });
      const text = yield* rememberFromChat({
        ticket: { id: ticketId, projectId: project.id },
        person,
        content,
      });
      yield* finishSidekickTicket({
        ticketId,
        answer: { ok: true, text },
        replyTo: { channelType: "chat", channelId: person.id, threadId: ticketId },
        by: { type: "worker", id: SIDEKICK_WORKER_ID },
        at,
      });
      return yield* getMyChat(ticketId, person);
    }
    const placement = yield* placeOrQueue({
      ticketId,
      requester,
      routing: input.routing,
      at,
    });
    if (placement.kind === "queued") yield* append(ticketId, "coordinator", QUEUED_MESSAGE);
    return yield* getMyChat(ticketId, person);
  });

/**
 * The Coordinator's acknowledgement of what was just said in `chat`, when one is due: only when
 * the send left no Coordinator line of its own (a queued, remembered or closed-chat send already
 * has one). `text` streams the acknowledgement as the model writes it and saves it, under `id`,
 * once complete. A model failure ends `text` early and saves nothing: the send stands without it.
 */
export const chatAck = (chat: ChatView) =>
  Effect.gen(function* () {
    const said = chat.messages.at(-1);
    if (said?.role !== "member") return undefined;
    const project = yield* Effect.orDie(
      Effect.flatMap(ProjectRepository, (p) => p.get(chat.ticket.projectId)),
    );
    const acknowledger = yield* ChatAcknowledger;
    const chats = yield* ChatMessageRepository;
    const clock = yield* Clock;
    const id = yield* Effect.flatMap(IdGenerator, (g) => g.next);
    let content = "";
    const save = Effect.gen(function* () {
      if (content.trim() === "") return;
      const createdAt = (yield* clock.now).toISOString();
      yield* chats.append({
        id,
        ticketId: chat.ticket.id,
        role: "coordinator",
        content,
        createdAt,
      });
    });
    const text = acknowledger
      .stream({
        projectName: project.name,
        content: said.content,
        followUp: chat.messages.filter((m) => m.role === "member").length > 1,
      })
      .pipe(
        Stream.tap((chunk) => Effect.sync(() => void (content += chunk))),
        Stream.onEnd(save),
        Stream.catchCause((cause) =>
          Stream.fromEffectDrain(Effect.logWarning("chat acknowledgement failed", cause)),
        ),
      );
    return { id, text };
  });

/**
 * A follow-up in a chat: recorded on the ticket for the next Worker. A finished, blocked or
 * stopped ticket is reopened, as a thread follow-up does in Discord.
 */
export const sendChatMessage = (input: {
  readonly person: ChatReader & { readonly name?: string | null | undefined };
  readonly ticketId: string;
  readonly content: string;
  /** The page's id for the message, so what it drew while sending matches what was saved. */
  readonly id?: string | undefined;
  readonly routing: ChatRouting;
}) =>
  Effect.gen(function* () {
    const { person, ticketId, content } = input;
    const { ticket } = yield* getMyChat(ticketId, person);
    const at = yield* nowIso;
    const message: InboundMessage = {
      channelType: "chat",
      externalId: yield* Effect.flatMap(IdGenerator, (g) => g.next),
      channelId: person.id,
      threadId: ticketId,
      sender: { id: person.id, ...(person.name ? { name: person.name } : {}) },
      content,
      raw: null,
      receivedAt: at,
    };
    yield* append(ticketId, "member", content, input.id);
    // The ticket is left as it is: nothing here is work for its Worker.
    if (yield* asksToRemember(content, "", input.routing)) {
      yield* append(ticketId, "coordinator", yield* rememberFromChat({ ticket, person, content }));
      return yield* getMyChat(ticketId, person);
    }
    yield* receiveFollowUp({ ticketId, message, at });
    if (canReopen(ticket.status)) {
      const reopened = yield* reopenTicket({
        ticket,
        by: { type: "person", id: person.id, name: person.name ?? null },
        at,
      });
      if (reopened !== undefined) {
        const placement = yield* placeOrQueue({
          ticketId,
          requester: { channelType: person.channelType, id: person.id },
          routing: input.routing,
          at,
        });
        yield* announceReopened({
          ticketId,
          from: ticket.status,
          queued: placement.kind === "queued",
        });
      }
    } else if (isTerminal(ticket.status)) {
      yield* append(ticketId, "coordinator", CHAT_CLOSED_MESSAGE);
    }
    return yield* getMyChat(ticketId, person);
  });

/**
 * Wraps the real gateway so replies for `chat` go into the chat's history, and every other
 * channel passes through. A chat has no buttons: a question to the member is posted as text
 * and answered by writing back.
 */
export const withChatChannel = (
  inner: typeof ChannelGateway.Service,
): Effect.Effect<
  typeof ChannelGateway.Service,
  never,
  ChatMessageRepository | IdGenerator | Clock
> =>
  Effect.gen(function* () {
    const chats = yield* ChatMessageRepository;
    const ids = yield* IdGenerator;
    const clock = yield* Clock;
    const say = (ticketId: string, content: string) =>
      Effect.gen(function* () {
        const id = yield* ids.next;
        const createdAt = (yield* clock.now).toISOString();
        yield* chats.append({ id, ticketId, role: "coordinator", content, createdAt });
        return id;
      });
    // A chat's replies always name the ticket as their thread (`ticketChannel`).
    const chatTicket = (target: { channelType: string; threadId?: string | undefined }) =>
      target.channelType === "chat" ? target.threadId : undefined;
    return {
      ...inner,
      send: (reply) => {
        const ticketId = chatTicket(reply);
        return ticketId === undefined
          ? inner.send(reply)
          : Effect.asVoid(say(ticketId, reply.content));
      },
      ask: (request) => {
        const ticketId = chatTicket(request);
        return ticketId === undefined
          ? inner.ask(request)
          : Effect.map(
              say(ticketId, [request.content, ...request.options.map((o) => `- ${o}`)].join("\n")),
              (messageId) => ({ messageId }),
            );
      },
    };
  });

/** What an admin sees where a private chat's words would be. */
export const CHAT_HIDDEN = "(private chat)";

const HIDDEN_EVENT_TYPES: ReadonlyArray<TicketEventType> = [
  "follow_up",
  "result",
  "comment",
  "status_update",
  "error",
];

// In someone else's private chat the ticket's request and title stay (the work is not out of the
// team's sight), but nothing said after it does. Every read an admin has goes through these.

/** True when the ticket is a private chat that `viewer` does not own. */
const isOthersChat = (ticketId: string, viewer: ChatReader | undefined) =>
  Effect.map(
    Effect.flatMap(TicketRepository, (t) => t.findThread(ticketId)),
    (thread) => thread?.channelType === "chat" && !(viewer && owns(viewer, thread.channelId)),
  );

const redactTicket = <T extends Ticket>(ticket: T): T => ({
  ...ticket,
  result: ticket.result === null ? null : CHAT_HIDDEN,
});

const redactEvent = (event: TicketEvent): TicketEvent =>
  HIDDEN_EVENT_TYPES.includes(event.type) ? { ...event, body: CHAT_HIDDEN, payload: {} } : event;

/** A ticket and its events as `viewer` may see them. */
export const hideChatConversation = <
  T extends {
    readonly ticket: Ticket;
    readonly events: ReadonlyArray<TicketEvent>;
  },
>(
  detail: T,
  viewer: ChatReader | undefined,
) =>
  Effect.map(isOthersChat(detail.ticket.id, viewer), (hidden): T =>
    hidden
      ? {
          ...detail,
          ticket: redactTicket(detail.ticket),
          events: detail.events.map(redactEvent),
        }
      : detail,
  );

/** A list of tickets as `viewer` may see it. */
export const hideChatResults = <T extends Ticket>(
  tickets: ReadonlyArray<T>,
  viewer: ChatReader | undefined,
) =>
  Effect.forEach(tickets, (ticket) =>
    Effect.map(isOthersChat(ticket.id, viewer), (hidden) =>
      hidden ? redactTicket(ticket) : ticket,
    ),
  );

/** The activity feed as `viewer` may see it. */
export const hideChatActivity = <
  T extends {
    readonly tickets: ReadonlyArray<Ticket>;
    readonly events: ReadonlyArray<TicketEvent>;
  },
>(
  feed: T,
  viewer: ChatReader | undefined,
) =>
  Effect.gen(function* () {
    const ids = new Set([...feed.tickets.map((t) => t.id), ...feed.events.map((e) => e.ticketId)]);
    const hidden = new Set(yield* Effect.filter([...ids], (id) => isOthersChat(id, viewer)));
    return {
      ...feed,
      tickets: feed.tickets.map((t) => (hidden.has(t.id) ? redactTicket(t) : t)),
      events: feed.events.map((e) => (hidden.has(e.ticketId) ? redactEvent(e) : e)),
    };
  });

/** A run as `viewer` may see it: the session transcript repeats the whole conversation. */
export const hideChatRun = <
  T extends {
    readonly run: { readonly ticketId: string };
    readonly events: ReadonlyArray<unknown>;
  },
>(
  transcript: T,
  viewer: ChatReader | undefined,
) =>
  Effect.map(isOthersChat(transcript.run.ticketId, viewer), (hidden): T =>
    hidden ? { ...transcript, events: [] } : transcript,
  );
