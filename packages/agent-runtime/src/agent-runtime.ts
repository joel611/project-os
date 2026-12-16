import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { AssistantMessage, Models } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  type Conversation,
  type ConversationId,
  createRegistry,
  DEFAULT_COMPACTION_POLICY,
  defineDoc,
  defineExtension,
  Harness,
  type Storage,
} from "@earendil-works/pi-durable";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { AgentRuntime, AgentRuntimeError, Sidekick, SidekickError } from "@project-os/core";
import {
  ADMIN_SESSION_INSTRUCTIONS,
  PROJECT_SESSION_INSTRUCTIONS,
  SIDEKICK_INSTRUCTIONS,
} from "@project-os/system-prompts";
import { Context, Effect, Layer } from "effect";
import { type AdminActions, makeAdminExtension } from "./admin-tools.ts";
import {
  makeSidekickExtension,
  SIDEKICK_ENDPOINTS,
  type SidekickEndpoints,
  type TokenSource,
} from "./sidekick-tools.ts";

export interface AgentRuntimeOptions {
  /** Pi storage. One process owns it at a time; the Harness is opened once per Coordinator. */
  readonly storage: Storage;
  readonly models: Models;
  /** Chat model (config). */
  readonly model: { readonly provider: string; readonly modelId: string };
  /** Coordinator actions exposed as tools to `admin:*` sessions. */
  readonly adminActions?: AdminActions;
  /** Where the Sidekick's tools call. Default: the real GitHub and Google Drive APIs. */
  readonly sidekickEndpoints?: SidekickEndpoints;
  /** Pi telemetry sink, e.g. `makeOtelTelemetry(...)`. Omitted: no-op. */
  readonly telemetry?: TelemetryContext | undefined;
}

/** Maps a session key (`project:<id>`, `admin:<channel>`) to its Pi conversation, durably. */
const Sessions = defineDoc<{ byKey: Record<string, number> }>({
  kind: "project-os.sessions",
  version: 1,
  scope: "session",
  initial: () => ({ byKey: {} }),
  checkpointWhen: () => true,
});

const fail = (e: unknown) =>
  new AgentRuntimeError({ message: e instanceof Error ? e.message : String(e) });

const ADMIN_PREFIX = "admin:";
const SIDEKICK_PREFIX = "sidekick:";

/** Any key that is not `admin:*` or `sidekick:*` is a project session. */
const kindOf = (key: string): "project" | "admin" | "sidekick" =>
  key.startsWith(SIDEKICK_PREFIX) ? "sidekick" : key.startsWith(ADMIN_PREFIX) ? "admin" : "project";

const INSTRUCTIONS = {
  project: PROJECT_SESSION_INSTRUCTIONS,
  admin: ADMIN_SESSION_INSTRUCTIONS,
  sidekick: SIDEKICK_INSTRUCTIONS,
};

/**
 * Admin and Sidekick history is compacted before it passes this many tokens, instead of near
 * the model's window (1M for Claude Sonnet 4.5 on OpenRouter, billed double above 200k).
 */
const HISTORY_TOKENS = 64_000;

/**
 * Pi Durable behind the `AgentRuntime` and `Sidekick` ports, on one Harness. One conversation
 * per session key, submissions keyed by `requestId`, resumed on open. Admin sessions get the
 * Coordinator action tools, `sidekick:<ticketId>` sessions the read-only Drive and GitHub
 * tools; project sessions get none (replies leave through `ChannelGateway`, never through Pi).
 * A project prompt carries the ticket facts it is answered from, so each one starts a new
 * context; admin and Sidekick sessions are dialogues and keep theirs, compacted.
 */
export const makeAgentRuntime = (options: AgentRuntimeOptions) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const admin = defineExtension({ name: "project-os-none" });
      const registry = createRegistry();
      const adminExtension = options.adminActions
        ? makeAdminExtension(options.adminActions)
        : undefined;
      if (adminExtension) registry.install(adminExtension);
      // Token sources of the Sidekick turns running now, by Pi conversation.
      const tokenSources = new Map<string, TokenSource>();
      const sidekickExtension = makeSidekickExtension({
        endpoints: options.sidekickEndpoints ?? SIDEKICK_ENDPOINTS,
        tokenSource: (conversationId) => (provider) => tokenSources.get(conversationId)!(provider),
      });
      registry.install(sidekickExtension);
      registry.install(admin);
      // Compaction starts `reserveTokens` below the window, so reserve all but HISTORY_TOKENS.
      const window =
        options.models.getModel(options.model.provider, options.model.modelId)?.contextWindow ?? 0;
      const reserveTokens = Math.max(
        DEFAULT_COMPACTION_POLICY.reserveTokens,
        window - HISTORY_TOKENS,
      );

      const harness = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: async () => {
            const h = await Harness.open(
              options.storage,
              {
                models: options.models,
                registry,
                settings: { compaction: { reserveTokens } },
                ...(options.telemetry ? { telemetry: options.telemetry } : {}),
              },
              context,
            );
            h.resume();
            return h;
          },
          catch: fail,
        }),
        (h) => Effect.promise(() => h.close(context)),
      );

      const agentFor = (key: string) => {
        const kind = kindOf(key);
        const extensions =
          kind === "sidekick"
            ? [sidekickExtension]
            : kind === "admin" && adminExtension
              ? [adminExtension]
              : [admin];
        return { model: options.model, extensions, instructions: INSTRUCTIONS[kind] };
      };

      // Serialise lookups so two first messages for one session do not create two conversations.
      const inflight = new Map<string, Promise<Conversation>>();
      const lookup = async (key: string): Promise<Conversation> => {
        const known = (await harness.snapshot(Sessions, context))?.byKey[key];
        const existing =
          known === undefined
            ? undefined
            : await harness.conversation(known as ConversationId, context);
        if (existing) return existing;
        const created = await harness.createConversation(
          { ownership: { kind: "ownerless" }, agent: agentFor(key) },
          context,
        );
        await harness.commit(async (tx) => {
          (await tx.doc(Sessions)).byKey[key] = created.id as unknown as number;
        }, context);
        return created;
      };
      const conversationFor = (key: string): Promise<Conversation> => {
        const pending = inflight.get(key) ?? lookup(key);
        inflight.set(key, pending);
        return pending.finally(() => {
          if (inflight.get(key) === pending) inflight.delete(key);
        });
      };

      const respond = async (
        input: {
          readonly sessionId: string;
          readonly prompt: string;
          readonly requestId?: string;
        },
        tokens?: TokenSource,
      ): Promise<string> => {
        const conversation = await conversationFor(input.sessionId);
        const conversationKey = String(conversation.id);
        if (tokens) tokenSources.set(conversationKey, tokens);
        try {
          // Same conversation, so a re-delivered `requestId` still finds its first answer.
          if (kindOf(input.sessionId) === "project") await conversation.reset(undefined, context);
          const submission = await conversation.submit(
            {
              type: "input",
              content: input.prompt,
              ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
            },
            context,
          );
          const settled = await submission.wait(context);
          if (settled.status !== "done" || settled.type !== "input") {
            throw new Error(`no answer (${settled.status})`);
          }
          const answer = await conversation.commit(
            (tx) => tx.entry(AssistantEntry, settled.answer),
            context,
          );
          // A `done` input always has its assistant answer entry.
          const message = answer?.model?.[0] as AssistantMessage;
          return message.content.map((c) => (c.type === "text" ? c.text : "")).join("");
        } finally {
          if (tokens) tokenSources.delete(conversationKey);
        }
      };

      return Context.make(AgentRuntime, {
        respond: (input) => Effect.tryPromise({ try: () => respond(input), catch: fail }),
      }).pipe(
        Context.add(Sidekick, {
          answer: (input) =>
            Effect.tryPromise({
              try: () =>
                respond(
                  {
                    sessionId: `${SIDEKICK_PREFIX}${input.ticketId}`,
                    prompt:
                      input.sourceContext === undefined
                        ? input.prompt
                        : `${input.sourceContext}\n\nUser request:\n${input.prompt}`,
                    ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
                  },
                  input.token,
                ),
              catch: (e) => new SidekickError({ message: fail(e).message }),
            }),
        }),
      );
    }),
  );
