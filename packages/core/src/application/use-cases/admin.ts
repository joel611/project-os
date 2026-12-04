import { Effect, Result } from "effect";
import { channelNameFrom, normalizeGithubRepo, slugFrom } from "@project-os/contracts";
import {
  aliasFrom,
  InvalidSourceAlias,
  InvalidSourceLink,
  normalizeAlias,
  SourceAlreadyLinked,
  sourceUrl,
  uniqueAlias,
  type Project,
  type ProjectSource,
  type ProjectSourceType,
  type SourceDirection,
} from "../../domain/index.ts";
import {
  ChannelGateway,
  IdGenerator,
  ProjectRepository,
  ProjectSourceRepository,
} from "../ports/index.ts";
import { CHANNEL_SOURCE_TYPES } from "./channels.ts";
import { audit, type AuditActor } from "./audit.ts";
import { nowIso } from "./tickets.ts";

export const createProject = (input: {
  readonly orgId: string;
  readonly name: string;
  readonly slug?: string;
  readonly customInstructions?: string;
}) =>
  Effect.gen(function* () {
    const at = yield* nowIso;
    return yield* (yield* ProjectRepository).insert({
      id: yield* (yield* IdGenerator).next,
      orgId: input.orgId,
      name: input.name,
      slug: input.slug ?? null,
      customInstructions: input.customInstructions ?? "",
      defaultResponseChannelId: null,
      channelDigest: true,
      channelDigestNotify: false,
      knowledgeMaintain: false,
      status: "active",
      createdBy: null,
      createdAt: at,
      updatedAt: at,
    } satisfies Project);
  });

export const updateProject = (input: {
  readonly projectId: string;
  readonly name?: string;
  readonly slug?: string | null;
  readonly customInstructions?: string;
  readonly channelDigest?: boolean;
  readonly channelDigestNotify?: boolean;
  readonly knowledgeMaintain?: boolean;
}) =>
  Effect.gen(function* () {
    const repo = yield* ProjectRepository;
    const current = yield* repo.get(input.projectId);
    return yield* repo.update({
      ...current,
      name: input.name ?? current.name,
      slug: input.slug === undefined ? current.slug : input.slug,
      customInstructions: input.customInstructions ?? current.customInstructions,
      channelDigest: input.channelDigest ?? current.channelDigest,
      channelDigestNotify: input.channelDigestNotify ?? current.channelDigestNotify,
      knowledgeMaintain: input.knowledgeMaintain ?? current.knowledgeMaintain,
      updatedAt: yield* nowIso,
    });
  });

/**
 * Renames a project and, when its slug was set, re-derives the slug from the new name. With
 * `renameChannel`, also renames its default Discord channel to match (Discord spelling) and
 * keeps the source's display name in step. The project keeps its new name when the channel
 * can't be renamed: `channelError` then says why, `channelRenamed` is false.
 */
export const renameProject = (input: {
  readonly projectId: string;
  readonly name: string;
  readonly renameChannel: boolean;
  readonly actor: AuditActor;
}) =>
  Effect.gen(function* () {
    const name = input.name.trim();
    const before = yield* (yield* ProjectRepository).get(input.projectId);
    const slug = before.slug === null ? null : slugFrom(name) || before.slug;
    const project = yield* updateProject({ projectId: input.projectId, name, slug });

    let channelName: string | null = null;
    let channelError: string | null = null;
    if (input.renameChannel) {
      const sources = yield* (yield* ProjectSourceRepository).listByProject(input.projectId);
      const source = sources.find(
        (s) => s.isDefaultResponse && s.type === CHANNEL_SOURCE_TYPES.discord,
      );
      const wanted = channelNameFrom(name);
      if (source === undefined) {
        channelError = "This project has no linked Discord channel.";
      } else if (wanted === "") {
        channelError = "The name has no letters or digits a Discord channel name can use.";
      } else {
        const renamed = yield* Effect.result(
          (yield* ChannelGateway).renameChannel({
            channelType: "discord",
            channelId: source.externalId,
            name: wanted,
          }),
        );
        if (Result.isFailure(renamed)) {
          channelError = renamed.failure.message;
        } else {
          channelName = renamed.success.name;
          yield* (yield* ProjectSourceRepository).update(input.projectId, source.id, {
            name: `#${channelName}`,
            updatedAt: yield* nowIso,
          });
        }
      }
    }

    const channelRenamed = channelName !== null;
    yield* audit({
      kind: "project",
      action: "renamed",
      actor: input.actor,
      projectId: input.projectId,
      summary: `Renamed project "${before.name}" to "${name}"${
        input.renameChannel
          ? channelRenamed
            ? ` and its channel to #${channelName}`
            : " (channel rename failed)"
          : ""
      }`,
      payload: {
        from: before.name,
        to: name,
        slug: project.slug,
        renameChannel: input.renameChannel,
        channelName,
        channelError,
      },
    });
    return { project, channelRenamed, channelName, channelError } as const;
  });

/** Validates and normalizes a caller's alias (see `normalizeAlias`). */
const checkAlias = (raw: string) => {
  const alias = normalizeAlias(raw);
  return alias === null
    ? Effect.fail(
        new InvalidSourceAlias({
          alias: raw,
          message:
            "An alias is lowercase letters and digits joined by '-' or '_', at most 40 characters.",
        }),
      )
    : Effect.succeed(alias);
};

/** Alias for a source nobody named: what kind of source it is. */
const TYPE_ALIAS: Record<ProjectSourceType, string> = {
  discord_channel: "discord",
  email_address: "email",
  clickup_list: "clickup",
  google_drive_folder: "drive",
  github_repo: "repo",
};

const blankToNull = (text: string | null | undefined) => {
  const trimmed = text?.trim();
  return trimmed ? trimmed : null;
};

/**
 * The id a source is stored under. A GitHub repo may arrive as any link form people paste
 * (`github.com/o/r`, `https://github.com/o/r.git`, …) and is stored as canonical `owner/repo`,
 * so every way in (dashboard, Discord, API, admin dialogue) keys on the same id.
 */
const checkExternalId = (type: ProjectSourceType, externalId: string) => {
  if (type !== "github_repo") return Effect.succeed(externalId);
  const repo = normalizeGithubRepo(externalId);
  return repo === null
    ? Effect.fail(
        new InvalidSourceLink({
          type,
          externalId,
          message: `"${externalId}" isn't a GitHub repo. Use owner/repo or https://github.com/owner/repo.`,
        }),
      )
    : Effect.succeed(repo);
};

/**
 * Links a source to a project. `alias` names what the source is for and must be unique in the
 * project among sources of its type; people and the admin dialogue always give one. When it is left out (channels the
 * Coordinator links itself) it is derived from `name` (or the type, when the name is just the
 * id), with a `-2`… suffix if that is taken.
 */
export const addSource = (input: {
  readonly projectId: string;
  readonly type: ProjectSourceType;
  readonly externalId: string;
  readonly name: string;
  readonly alias?: string | undefined;
  readonly description?: string | null | undefined;
  readonly direction?: SourceDirection;
  readonly isDefaultResponse?: boolean;
  readonly config?: unknown;
}) =>
  Effect.gen(function* () {
    yield* (yield* ProjectRepository).get(input.projectId);
    const externalId = yield* checkExternalId(input.type, input.externalId);
    // A repo's name was usually copied from the link it came with; keep it in step.
    const name = input.name === input.externalId ? externalId : input.name;
    const sources = yield* ProjectSourceRepository;
    const alias =
      input.alias === undefined
        ? uniqueAlias(
            // A name that is just the id (e.g. a raw channel id) says nothing: use the type.
            input.name === input.externalId
              ? TYPE_ALIAS[input.type]
              : aliasFrom(input.name, TYPE_ALIAS[input.type]),
            new Set(
              (yield* sources.listByProject(input.projectId))
                .filter((s) => s.type === input.type)
                .map((s) => s.alias),
            ),
          )
        : yield* checkAlias(input.alias);
    const at = yield* nowIso;
    const inserted = yield* sources.insert({
      id: yield* (yield* IdGenerator).next,
      projectId: input.projectId,
      type: input.type,
      externalId,
      name,
      alias,
      description: blankToNull(input.description),
      direction: input.direction ?? "both",
      isDefaultResponse: false,
      config: input.config ?? null,
      status: "active",
      connectedBy: null,
      createdAt: at,
      updatedAt: at,
    } satisfies ProjectSource);
    // `setDefaultResponse` clears the flag on the project's other sources.
    return input.isDefaultResponse === true
      ? yield* sources.setDefaultResponse(input.projectId, inserted.id)
      : inserted;
  });

/**
 * A project's active sources as Workers see them: alias and description first, so a Worker
 * told "the design docs" can find the Drive folder or repo they mean.
 */
export const listProjectSources = (input: { readonly projectId: string }) =>
  Effect.gen(function* () {
    yield* (yield* ProjectRepository).get(input.projectId);
    const sources = yield* (yield* ProjectSourceRepository).listByProject(input.projectId);
    return activeSourceMetadata(sources);
  });

/** Only linked, active source metadata goes into agent context, not credentials or contents. */
export const activeSourceMetadata = (sources: ReadonlyArray<ProjectSource>) =>
  sources
    .filter((s) => s.status === "active")
    .map((s) => ({
      alias: s.alias,
      description: s.description,
      type: s.type,
      externalId: s.externalId,
      name: s.name,
      url: sourceUrl(s),
    }));

/** Renames a source's alias and/or changes its description (`null` or blank clears it). */
export const updateSource = (input: {
  readonly projectId: string;
  readonly sourceId: string;
  readonly alias?: string | undefined;
  readonly description?: string | null | undefined;
}) =>
  Effect.gen(function* () {
    const alias = input.alias === undefined ? undefined : yield* checkAlias(input.alias);
    return yield* (yield* ProjectSourceRepository).update(input.projectId, input.sourceId, {
      ...(alias === undefined ? {} : { alias }),
      ...(input.description === undefined ? {} : { description: blankToNull(input.description) }),
      updatedAt: yield* nowIso,
    });
  });

/**
 * Unlinks a source from its project. A channel source stops routing messages to the project;
 * if it was the reply channel, the project has none until another is set. Tickets keep their
 * own thread, so nothing else points at the source.
 */
export const removeSource = (input: { readonly projectId: string; readonly sourceId: string }) =>
  Effect.flatMap(ProjectSourceRepository, (repo) => repo.remove(input.projectId, input.sourceId));

/**
 * Makes `externalId` the project's default reply channel. Links it first if it is new;
 * refuses a channel that already belongs to another project (1:1 channel → project).
 */
export const setDefaultChannel = (input: {
  readonly projectId: string;
  readonly externalId: string;
  readonly type?: ProjectSourceType;
}) =>
  Effect.gen(function* () {
    const type = input.type ?? "discord_channel";
    yield* (yield* ProjectRepository).get(input.projectId);
    const sources = yield* ProjectSourceRepository;
    const existing = yield* sources.findByExternal(type, input.externalId);
    if (!existing) {
      return yield* addSource({
        projectId: input.projectId,
        type,
        externalId: input.externalId,
        name: input.externalId,
        isDefaultResponse: true,
      });
    }
    if (existing.projectId !== input.projectId) {
      return yield* new SourceAlreadyLinked({
        type,
        externalId: input.externalId,
        projectId: existing.projectId,
      });
    }
    return yield* sources.setDefaultResponse(input.projectId, existing.id);
  });

/**
 * Creates a Project and, through the Discord adapter, a new channel for it, linked as the
 * project's default reply channel. The project is kept when the channel can't be created:
 * the result then carries `channelError` so the admin can link an existing channel instead.
 */
export const createProjectWithChannel = (input: {
  readonly orgId: string;
  readonly name: string;
  readonly slug?: string;
  readonly customInstructions?: string;
}) =>
  Effect.gen(function* () {
    const project = yield* createProject(input);
    const created = yield* Effect.result(
      (yield* ChannelGateway).createChannel({ channelType: "discord", name: input.name }),
    );
    if (Result.isFailure(created)) {
      return { project, source: null, channelError: created.failure.message } as const;
    }
    const source = yield* addSource({
      projectId: project.id,
      type: CHANNEL_SOURCE_TYPES.discord,
      externalId: created.success.channelId,
      name: `#${created.success.name}`,
      isDefaultResponse: true,
    });
    return { project, source, channelError: null } as const;
  });
