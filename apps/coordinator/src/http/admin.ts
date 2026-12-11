import { KbSaveInput, ProjectSourceType, TicketStatus } from "@project-os/contracts";
import {
  acceptKbChange,
  addSource,
  updateProject as updateProjectUseCase,
  renameProject as renameProjectUseCase,
  type AuditActor,
  Clock,
  createProject as createProjectUseCase,
  createProjectWithChannel,
  kbListChanges,
  kbListLog,
  kbListPages,
  kbReadPage,
  rejectKbChange,
  revertKbChange,
  saveKbPage,
  KbChangeNotFound,
  KnowledgeBaseRepository,
  ProjectRepository,
  ProjectSourceRepository,
  readMemory,
  removeSource,
  TicketRepository,
  updateSource,
  WorkerRepository,
  workerStatus,
} from "@project-os/core";
import { Effect, Schema } from "effect";

export const CreateProjectBody = Schema.Struct({
  name: Schema.NonEmptyString,
  slug: Schema.optionalKey(Schema.String),
  customInstructions: Schema.optionalKey(Schema.String),
  /** Also create a Discord channel and link it as the reply channel. Default: no. */
  createChannel: Schema.optionalKey(Schema.Boolean),
});

export const UpdateProjectBody = Schema.Struct({
  name: Schema.optionalKey(Schema.NonEmptyString),
  slug: Schema.optionalKey(Schema.NullOr(Schema.String)),
  customInstructions: Schema.optionalKey(Schema.String),
  channelDigest: Schema.optionalKey(Schema.Boolean),
  channelDigestNotify: Schema.optionalKey(Schema.Boolean),
  knowledgeMaintain: Schema.optionalKey(Schema.Boolean),
});

export const RenameProjectBody = Schema.Struct({
  name: Schema.NonEmptyString,
  renameChannel: Schema.Boolean,
});

export const CreateSourceBody = Schema.Struct({
  type: ProjectSourceType,
  externalId: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  alias: Schema.NonEmptyString,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  direction: Schema.optionalKey(Schema.Literals(["inbound", "outbound", "both"])),
  isDefaultResponse: Schema.optionalKey(Schema.Boolean),
  config: Schema.optionalKey(Schema.Unknown),
});

export const UpdateSourceBody = Schema.Struct({
  alias: Schema.optionalKey(Schema.NonEmptyString),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const UpdateStatusBody = Schema.Struct({
  status: TicketStatus,
  error: Schema.optionalKey(Schema.String),
});

export const CreateTaskTypeBody = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  instructions: Schema.optionalKey(Schema.String),
});

export const UpdateTaskTypeBody = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  instructions: Schema.optionalKey(Schema.String),
});

export const BrowseSkillsBody = Schema.Struct({ source: Schema.NonEmptyString });

export const AddSkillsBody = Schema.Struct({
  source: Schema.NonEmptyString,
  slugs: Schema.NonEmptyArray(Schema.NonEmptyString),
});

export const UpdateSkillsBody = Schema.Struct({
  skillIds: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
});

export const AssignBody = Schema.Struct({ workerId: Schema.NonEmptyString });

export const SaveKbPageBody = KbSaveInput;

export const decode = <S extends Schema.Decoder<unknown>>(schema: S, body: unknown) =>
  Schema.decodeUnknownEffect(schema)(body);

export const createProject = (
  orgId: string,
  { createChannel, ...body }: typeof CreateProjectBody.Type,
) =>
  Effect.gen(function* () {
    if (createChannel) return yield* createProjectWithChannel({ ...body, orgId });
    const project = yield* createProjectUseCase({ ...body, orgId });
    return { project, source: null, channelError: null };
  });

export const updateProject = (projectId: string, body: typeof UpdateProjectBody.Type) =>
  updateProjectUseCase({ projectId, ...body });

export const renameProject = (
  projectId: string,
  body: typeof RenameProjectBody.Type,
  actor: AuditActor,
) => renameProjectUseCase({ projectId, ...body, actor });

export const listProjects = Effect.flatMap(ProjectRepository, (repo) => repo.list);

export const getProject = (projectId: string) =>
  Effect.gen(function* () {
    const project = yield* (yield* ProjectRepository).get(projectId);
    const sources = yield* (yield* ProjectSourceRepository).listByProject(projectId);
    return { project, sources };
  });

export const listProjectMemory = (projectId: string) =>
  Effect.gen(function* () {
    yield* (yield* ProjectRepository).get(projectId);
    return yield* readMemory({ projectId });
  });

export const listWorkers = (staleAfterMs: number) =>
  Effect.gen(function* () {
    const now = yield* Effect.flatMap(Clock, (c) => c.now);
    const workers = yield* (yield* WorkerRepository).list;
    return workers.map((w) => ({ ...w, status: workerStatus(w, now, staleAfterMs) }));
  });

/** Most Tickets `GET /workers/:id` returns, newest first. */
export const WORKER_TICKET_LIMIT = 50;

/** One Worker with its online status and the Tickets assigned to it, newest first. */
export const getWorker = (workerId: string, staleAfterMs: number) =>
  Effect.gen(function* () {
    const now = yield* Effect.flatMap(Clock, (c) => c.now);
    const worker = yield* (yield* WorkerRepository).get(workerId);
    const tickets = yield* (yield* TicketRepository).listByWorker(workerId, WORKER_TICKET_LIMIT);
    return { worker: { ...worker, status: workerStatus(worker, now, staleAfterMs) }, tickets };
  });

export const linkSource = (projectId: string, body: typeof CreateSourceBody.Type) =>
  addSource({ projectId, ...body });

export const editSource = (
  projectId: string,
  sourceId: string,
  body: typeof UpdateSourceBody.Type,
) => updateSource({ projectId, sourceId, ...body });

export const unlinkSource = (projectId: string, sourceId: string) =>
  removeSource({ projectId, sourceId });

export const listProjectTickets = (projectId: string) =>
  Effect.gen(function* () {
    yield* (yield* ProjectRepository).get(projectId);
    return yield* (yield* TicketRepository).listByProject(projectId);
  });

// Knowledge Base. Every route checks the project first so an unknown one is a 404.

export const listKnowledgePages = (projectId: string) =>
  Effect.gen(function* () {
    yield* (yield* ProjectRepository).get(projectId);
    return yield* kbListPages({ projectId });
  });

export const getKnowledgePage = (projectId: string, slug: string) =>
  Effect.gen(function* () {
    yield* (yield* ProjectRepository).get(projectId);
    return yield* kbReadPage({ projectId, slug });
  });

export const saveKnowledgePage = (
  projectId: string,
  slug: string,
  body: typeof SaveKbPageBody.Type,
  actorId: string,
) =>
  Effect.gen(function* () {
    yield* (yield* ProjectRepository).get(projectId);
    yield* saveKbPage({ projectId, actor: actorId, slug, ...body });
    return yield* kbReadPage({ projectId, slug });
  });

export const listKnowledgeChanges = (
  projectId: string,
  options: {
    readonly status?: "proposed" | "applied" | "accepted" | "rejected" | "reverted";
    readonly limit?: number;
  },
) =>
  Effect.gen(function* () {
    yield* (yield* ProjectRepository).get(projectId);
    return yield* kbListChanges({ projectId, ...options });
  });

/** Runs a decision on a change, only when the change belongs to the project in the URL. */
export const decideKnowledgeChange = (
  projectId: string,
  changeId: string,
  decision: "accept" | "reject" | "revert",
  actorId: string,
) =>
  Effect.gen(function* () {
    yield* (yield* ProjectRepository).get(projectId);
    const kb = yield* KnowledgeBaseRepository;
    const change = yield* kb.getChange(changeId);
    if (change === null || change.projectId !== projectId) {
      return yield* new KbChangeNotFound({ changeId });
    }
    const run = { accept: acceptKbChange, reject: rejectKbChange, revert: revertKbChange }[
      decision
    ];
    yield* run({ changeId, decidedBy: actorId });
    return {
      change: (yield* kb.getChange(changeId))!,
      revisions: yield* kb.listRevisions(changeId),
    };
  });

export const listKnowledgeLog = (projectId: string, limit: number) =>
  Effect.gen(function* () {
    yield* (yield* ProjectRepository).get(projectId);
    return yield* kbListLog({ projectId, limit });
  });
