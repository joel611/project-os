import type {
  ChannelMessage,
  ChatMessage,
  AuditEntry,
  AuditKind,
  ChannelType,
  EmailItem,
  MemoryEntry,
  MemoryEntryType,
  Requester,
  Run,
} from "@project-os/contracts";
import { Context, type Effect } from "effect";
import type { Project, ProjectNotFound } from "../../domain/project/index.ts";
import type {
  ProjectSource,
  ProjectSourceType,
  SourceAlreadyLinked,
  SourceAliasTaken,
  SourceNotFound,
} from "../../domain/project-source/index.ts";
import type {
  ClaimConflict,
  InvalidTransition,
  Ticket,
  TicketEvent,
  TicketNotFound,
  TicketStatus,
  TicketThread,
} from "../../domain/ticket/index.ts";
import type {
  Skill,
  SkillNotFound,
  TaskType,
  TaskTypeNameTaken,
  TaskTypeNotFound,
} from "../../domain/skill/index.ts";
import type { Worker, WorkerNotFound, WorkerType } from "../../domain/worker/index.ts";

export class TicketRepository extends Context.Service<
  TicketRepository,
  {
    readonly insert: (ticket: Ticket) => Effect.Effect<Ticket>;
    readonly get: (id: string) => Effect.Effect<Ticket, TicketNotFound>;
    /** Tickets in `assigned` for this worker, oldest `assignedAt` first. */
    readonly listAssigned: (workerId: string) => Effect.Effect<ReadonlyArray<Ticket>>;
    readonly listByStatus: (
      statuses: ReadonlyArray<TicketStatus>,
    ) => Effect.Effect<ReadonlyArray<Ticket>>;
    /** `open → assigned`, stamping the worker. `workerId` null = any worker of that type. */
    readonly assign: (
      ticketId: string,
      worker: { readonly workerType: WorkerType; readonly workerId: string | null },
      at: string,
    ) => Effect.Effect<Ticket, TicketNotFound | InvalidTransition>;
    /**
     * Atomic `assigned → open` for a ticket still `assigned` to `workerId`: clears the worker
     * so the ticket is Queued again, keeping its `createdAt`. Fails `InvalidTransition` once
     * the worker has claimed it (or it was released or reassigned).
     */
    readonly release: (
      ticketId: string,
      workerId: string,
      at: string,
    ) => Effect.Effect<Ticket, TicketNotFound | InvalidTransition>;
    /**
     * Atomic `completed | failed | blocked → open` (see `reopenTicket`): the ticket is Queued again with
     * no worker and its last run cleared. Fails `InvalidTransition` from any other status.
     */
    readonly reopen: (
      ticketId: string,
      at: string,
      expected?: TicketStatus,
    ) => Effect.Effect<Ticket, TicketNotFound | InvalidTransition>;
    /**
     * Atomic reassign (see `reassignTicket`): back to `assigned` for `worker`. Applied only if
     * the status and worker it was read with still hold, so it loses cleanly to a concurrent
     * claim, finish, or reassign.
     */
    readonly reassign: (
      ticketId: string,
      worker: { readonly workerType: WorkerType; readonly workerId: string },
      at: string,
    ) => Effect.Effect<Ticket, TicketNotFound | InvalidTransition>;
    /** Atomic `assigned → in_progress`. Two concurrent claims: exactly one wins. */
    readonly claim: (
      ticketId: string,
      workerId: string,
      at: string,
    ) => Effect.Effect<Ticket, TicketNotFound | ClaimConflict>;
    readonly updateStatus: (
      ticketId: string,
      to: TicketStatus,
      at: string,
      extra?: { readonly result?: unknown; readonly error?: string | null },
    ) => Effect.Effect<Ticket, TicketNotFound | InvalidTransition>;
    /** Appends the event and bumps the ticket's `lastActivityAt`. */
    readonly appendEvent: (event: TicketEvent) => Effect.Effect<TicketEvent, TicketNotFound>;
    readonly listEvents: (
      ticketId: string,
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<TicketEvent>, TicketNotFound>;
    /** Records the channel thread a ticket's conversation lives in (one per ticket). */
    readonly linkThread: (thread: TicketThread) => Effect.Effect<TicketThread, TicketNotFound>;
    /** The ticket's thread, if it has one. */
    readonly findThread: (ticketId: string) => Effect.Effect<TicketThread | undefined>;
    /** Thread → ticket lookup. `undefined` when the thread is not a ticket's. */
    readonly findByThread: (
      channelType: TicketThread["channelType"],
      threadId: string,
    ) => Effect.Effect<TicketThread | undefined>;
    /**
     * Tickets this person is involved in: they asked for it (`requester`), or wrote its first
     * message or a follow-up (a message in its thread, an answer to one of its prompts). Newest
     * `lastActivityAt` first.
     */
    readonly listInvolving: (person: Requester) => Effect.Effect<ReadonlyArray<Ticket>>;
    /** Events on every ticket with `createdAt >= since`: the newest `limit`, oldest first. */
    readonly listEventsSince: (
      since: string,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<TicketEvent>>;
    /**
     * Tickets with `updatedAt >= since`, plus every ticket in one of `alsoStatuses`. Ordered
     * like `listByProject`.
     */
    readonly listUpdatedSince: (
      since: string,
      alsoStatuses: ReadonlyArray<TicketStatus>,
    ) => Effect.Effect<ReadonlyArray<Ticket>>;
    /** The events of one type on these tickets, each ticket's oldest first. */
    readonly listEventsOfType: (
      ticketIds: ReadonlyArray<string>,
      type: TicketEvent["type"],
    ) => Effect.Effect<ReadonlyArray<TicketEvent>>;
    /** A project's tickets, by status, then worker, then insertion. */
    readonly listByProject: (projectId: string) => Effect.Effect<ReadonlyArray<Ticket>>;
    /** The newest `limit` tickets this worker has held, newest `createdAt` first. */
    readonly listByWorker: (
      workerId: string,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<Ticket>>;
  }
>()("@project-os/core/TicketRepository") {}

export class ProjectRepository extends Context.Service<
  ProjectRepository,
  {
    readonly insert: (project: Project) => Effect.Effect<Project>;
    readonly get: (id: string) => Effect.Effect<Project, ProjectNotFound>;
    readonly list: Effect.Effect<ReadonlyArray<Project>>;
    /** Replaces the stored row with the same id. */
    readonly update: (project: Project) => Effect.Effect<Project, ProjectNotFound>;
  }
>()("@project-os/core/ProjectRepository") {}

export class ProjectSourceRepository extends Context.Service<
  ProjectSourceRepository,
  {
    /**
     * Fails with `SourceAlreadyLinked` if `(type, externalId)` exists (1:1 channel → project),
     * or `SourceAliasTaken` if the project already has a source with this alias.
     */
    readonly insert: (
      source: ProjectSource,
    ) => Effect.Effect<ProjectSource, SourceAlreadyLinked | SourceAliasTaken>;
    /** Channel → project lookup. `undefined` when the channel is not linked. */
    readonly findByExternal: (
      type: ProjectSourceType,
      externalId: string,
    ) => Effect.Effect<ProjectSource | undefined>;
    readonly listByProject: (projectId: string) => Effect.Effect<ReadonlyArray<ProjectSource>>;
    /** Marks one source as the project's default response; clears the flag on the others. */
    readonly setDefaultResponse: (
      projectId: string,
      sourceId: string,
    ) => Effect.Effect<ProjectSource, SourceNotFound>;
    /** Changes a source's alias, display name and/or description. Fails if the alias is taken in the project. */
    readonly update: (
      projectId: string,
      sourceId: string,
      patch: {
        readonly alias?: string;
        readonly name?: string;
        readonly description?: string | null;
        readonly updatedAt: string;
      },
    ) => Effect.Effect<ProjectSource, SourceNotFound | SourceAliasTaken>;
    /**
     * Deletes a project's source and returns it. Its `(type, externalId)` is free to link again,
     * and a channel it named stops routing to the project.
     */
    readonly remove: (
      projectId: string,
      sourceId: string,
    ) => Effect.Effect<ProjectSource, SourceNotFound>;
  }
>()("@project-os/core/ProjectSourceRepository") {}

export class MemoryRepository extends Context.Service<
  MemoryRepository,
  {
    readonly insert: (entry: MemoryEntry) => Effect.Effect<MemoryEntry>;
    /** Newest first. */
    readonly list: (
      projectId: string,
      options?: { readonly type?: MemoryEntryType; readonly limit?: number },
    ) => Effect.Effect<ReadonlyArray<MemoryEntry>>;
    readonly search: (
      projectId: string,
      query: string,
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<MemoryEntry>>;
    /** Entries the Knowledge Base maintainer has not read yet, oldest first. */
    readonly listUningested: (
      projectId: string,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<MemoryEntry>>;
    /** Marks entries as read by the Knowledge Base maintainer. */
    readonly markIngested: (ids: ReadonlyArray<string>, at: string) => Effect.Effect<void>;
  }
>()("@project-os/core/MemoryRepository") {}

/** A project with channel messages the Channel Digest hasn't read yet. */
export interface PendingChannel {
  readonly projectId: string;
  readonly count: number;
  /** `sentAt` of its oldest and newest waiting message. */
  readonly oldestAt: string;
  readonly newestAt: string;
}

/** Channel messages held for the Channel Digest. Digested rows are removed. */
export class ChannelMessageRepository extends Context.Service<
  ChannelMessageRepository,
  {
    /** Stores a message; false when one with the same `(channelType, externalId)` is already there. */
    readonly append: (message: ChannelMessage) => Effect.Effect<boolean>;
    /** Projects with waiting messages. */
    readonly pending: Effect.Effect<ReadonlyArray<PendingChannel>>;
    /** A project's waiting messages, oldest first. */
    readonly list: (
      projectId: string,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<ChannelMessage>>;
    readonly remove: (ids: ReadonlyArray<string>) => Effect.Effect<void>;
    /** Drops messages sent before `at` (ones a failing digest never got to). Returns how many. */
    readonly removeSentBefore: (at: string) => Effect.Effect<number>;
  }
>()("@project-os/core/ChannelMessageRepository") {}

/** What was said in members' private chats, oldest first. A chat is a Ticket's thread. */
export class ChatMessageRepository extends Context.Service<
  ChatMessageRepository,
  {
    readonly append: (message: ChatMessage) => Effect.Effect<void>;
    readonly list: (ticketId: string) => Effect.Effect<ReadonlyArray<ChatMessage>>;
  }
>()("@project-os/core/ChatMessageRepository") {}

/** Filters for reading the audit log; entries come newest first. */
export interface AuditQuery {
  /** Only this project's entries. Unset: every entry, with or without a project. */
  readonly projectId?: string;
  /** Only entries about this Worker. */
  readonly workerId?: string;
  readonly kind?: AuditKind;
  /** Only entries logged before this position: the `next` of the previous page. */
  readonly before?: number;
  readonly limit: number;
}

/** Entries newest first, in the order they were logged; `next` is null on the last page. */
export interface AuditListing {
  readonly entries: ReadonlyArray<AuditEntry>;
  readonly next: number | null;
}

/** The append-only audit log: inbound messages, digest runs, Worker and Ticket changes. */
export class AuditLogRepository extends Context.Service<
  AuditLogRepository,
  {
    /**
     * Stores an entry. With a `dedupeKey`, a second entry with the same key is dropped and
     * this returns false (an inbound message delivered twice, a Worker outage seen twice).
     */
    readonly append: (entry: AuditEntry, dedupeKey?: string) => Effect.Effect<boolean>;
    readonly list: (query: AuditQuery) => Effect.Effect<AuditListing>;
    /** Drops entries older than `at`. Returns how many. */
    readonly removeBefore: (at: string) => Effect.Effect<number>;
  }
>()("@project-os/core/AuditLogRepository") {}

export class WorkerRepository extends Context.Service<
  WorkerRepository,
  {
    /** Registers the worker on first heartbeat, else updates `lastSeenAt` / `currentTicketId`. */
    readonly heartbeat: (input: {
      readonly workerId: string;
      readonly workerType: WorkerType;
      readonly ticketId: string | null;
      readonly at: string;
    }) => Effect.Effect<Worker>;
    readonly get: (id: string) => Effect.Effect<Worker, WorkerNotFound>;
    readonly list: Effect.Effect<ReadonlyArray<Worker>>;
    /**
     * Creates a registered device, authenticated by `secretHash`: a personal worker owned by
     * one person, or (owner null) a shared worker an admin added to the pool.
     */
    readonly register: (input: {
      readonly id: string;
      readonly workerType: WorkerType;
      readonly owner: { readonly channelType: ChannelType; readonly id: string } | null;
      readonly name: string;
      readonly secretHash: string;
      readonly at: string;
    }) => Effect.Effect<Worker>;
    /** The registered worker whose secret hashes to `secretHash`, if any. */
    readonly findBySecretHash: (secretHash: string) => Effect.Effect<Worker | undefined>;
    /** Personal workers this person registered. */
    readonly listByOwner: (
      channelType: ChannelType,
      ownerId: string,
    ) => Effect.Effect<ReadonlyArray<Worker>>;
    /** Deletes the worker (its secret stops working). Returns false if there was none. */
    readonly remove: (id: string) => Effect.Effect<boolean>;
  }
>()("@project-os/core/WorkerRepository") {}

/** Task types and the skills pinned in them. Skill files are read separately: lists stay small. */
export class SkillRepository extends Context.Service<
  SkillRepository,
  {
    readonly listSets: Effect.Effect<ReadonlyArray<TaskType>>;
    readonly getSet: (id: string) => Effect.Effect<TaskType, TaskTypeNotFound>;
    /** Fails `TaskTypeNameTaken` when another set has the name. */
    readonly insertSet: (set: TaskType) => Effect.Effect<TaskType, TaskTypeNameTaken>;
    readonly updateSet: (
      id: string,
      patch: {
        readonly name?: string;
        readonly description?: string;
        readonly updatedAt: string;
      },
    ) => Effect.Effect<TaskType, TaskTypeNotFound | TaskTypeNameTaken>;
    /** Removes the set and its skills; tickets that used it keep only the dangling id. */
    readonly deleteSet: (id: string) => Effect.Effect<void, TaskTypeNotFound>;
    readonly listSkills: (setId: string) => Effect.Effect<ReadonlyArray<Skill>>;
    readonly getSkill: (id: string) => Effect.Effect<Skill, SkillNotFound>;
    /**
     * Adds a skill, or replaces the one with the same `(set, source, slug)`, keeping its id.
     * Returns the stored skill. The files live in the asset store, at `skill.archiveKey`.
     */
    readonly upsertSkill: (skill: Skill) => Effect.Effect<Skill>;
    readonly removeSkill: (id: string) => Effect.Effect<void, SkillNotFound>;
  }
>()("@project-os/core/SkillRepository") {}

/** One row per agent session on a Ticket; the transcript lives in file storage. */
export class RunRepository extends Context.Service<
  RunRepository,
  {
    readonly get: (id: string) => Effect.Effect<Run | undefined>;
    /** Inserts the run or updates it without erasing an outstanding stop signal. */
    readonly save: (run: Run, assignedAt?: string | null) => Effect.Effect<void>;
    /** Atomically stops a live run and its matching ticket assignment. */
    readonly requestStop: (ticketId: string, runId: string, at: string) => Effect.Effect<boolean>;
    /** A ticket's runs, oldest first. */
    readonly listByTicket: (ticketId: string) => Effect.Effect<ReadonlyArray<Run>>;
    /** Runs started before `at` whose transcript is still stored. */
    readonly listStoredBefore: (at: string) => Effect.Effect<ReadonlyArray<Run>>;
  }
>()("@project-os/core/RunRepository") {}

/** A person's mailbox: whether it is read, and where the last sync stopped. */
export interface Mailbox {
  readonly owner: Requester;
  readonly enabled: boolean;
  /** Opted in: a filed email that asks for work opens a Ticket. */
  readonly createTasks: boolean;
  /** What is read: `all` or one Gmail label id. Null until chosen; a mailbox without one is not read. */
  readonly label: string | null;
  /** Gmail history id of the last message seen; null until the first sync. */
  readonly cursor: string | null;
  readonly lastSyncAt: string | null;
  /** The Gmail link is gone or lacks the read scope: the person has to `/connect google` again. */
  readonly needsReconnect: boolean;
}

/** Emails held for the Email Digest, and the mailboxes they come from. */
export class EmailRepository extends Context.Service<
  EmailRepository,
  {
    readonly mailbox: (owner: Requester) => Effect.Effect<Mailbox | null>;
    readonly saveMailbox: (mailbox: Mailbox) => Effect.Effect<void>;
    /** Mailboxes that are switched on. */
    readonly enabledMailboxes: Effect.Effect<ReadonlyArray<Mailbox>>;
    /** Stores an email; false when the owner already has one with that `messageId`. */
    readonly insert: (email: EmailItem) => Effect.Effect<boolean>;
    readonly get: (id: string) => Effect.Effect<EmailItem | null>;
    readonly update: (
      id: string,
      patch: Partial<
        Pick<
          EmailItem,
          "status" | "projectId" | "assignedBy" | "body" | "suggestedProjectId" | "confidence"
        >
      >,
    ) => Effect.Effect<void>;
    /** The owner's emails still waiting for a project, newest first. */
    readonly listUnassigned: (owner: Requester) => Effect.Effect<ReadonlyArray<EmailItem>>;
    /** Emails people filed by hand, newest first: what the classifier learns from. */
    readonly examples: (limit: number) => Effect.Effect<ReadonlyArray<EmailItem>>;
    /** Drops waiting and dismissed emails received before `waitingBefore`, filed ones before `filedBefore`. */
    readonly removeOlder: (input: {
      readonly waitingBefore: string;
      readonly filedBefore: string;
    }) => Effect.Effect<number>;
  }
>()("@project-os/core/EmailRepository") {}
