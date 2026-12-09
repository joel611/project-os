import { allows, normalizeGithubRepo, ROLE_GRANTS } from "@project-os/contracts";
import { Effect } from "effect";
import { ACTIVE_STATUSES, WorkerUnauthorized } from "../../domain/index.ts";
import { ProjectRepository, ProjectSourceRepository, TicketRepository } from "../ports/index.ts";
import { guardTicketAccess, type McpCaller, type McpPrincipal } from "./personal-workers.ts";
import { getPrompt } from "./prompts.ts";

/**
 * MCP guard for project tools (memory, sources, knowledge). A Worker must hold an unfinished
 * ticket (assigned, in progress or blocked) in `projectId`, and a `ticketId` to link must be one
 * of them. A person holds no ticket: their dashboard role must grant `knowledge:<action>`
 * (`read` for reading tools, `update` for writing ones), and they link no ticket.
 */
export const guardProjectAccess = (
  projectId: string,
  caller: McpPrincipal,
  ticketId?: string,
  action: "read" | "update" = "read",
) =>
  Effect.gen(function* () {
    if (caller.kind === "person") {
      if (!allows(ROLE_GRANTS[caller.role], "knowledge", action)) {
        return yield* new WorkerUnauthorized({
          workerId: caller.id,
          message: `Your role may not ${action === "read" ? "read" : "change"} project knowledge.`,
        });
      }
      if (ticketId !== undefined) {
        return yield* new WorkerUnauthorized({
          workerId: caller.id,
          message: "A person's calls link no ticket.",
        });
      }
      return;
    }
    const held = (yield* (yield* TicketRepository).listByStatus(ACTIVE_STATUSES)).filter(
      (t) => t.workerId === caller.id && t.projectId === projectId,
    );
    if (held.length === 0) {
      return yield* new WorkerUnauthorized({
        workerId: caller.id,
        message: "This worker holds no unfinished ticket in this project.",
      });
    }
    if (ticketId !== undefined && !held.some((t) => t.id === ticketId)) {
      return yield* new WorkerUnauthorized({
        workerId: caller.id,
        message: "That ticket isn't one this worker holds in this project.",
      });
    }
  });

/**
 * The Project whose `github_repo` source matches a git remote URL, or null. `(type, externalId)`
 * is unique, so a repo maps to at most one Project. A removed source no longer matches.
 */
export const projectForRepo = (input: { readonly remoteUrl: string }) =>
  Effect.gen(function* () {
    const repo = normalizeGithubRepo(input.remoteUrl);
    if (repo === null) return { project: null };
    const source = yield* (yield* ProjectSourceRepository).findByExternal("github_repo", repo);
    if (source === undefined || source.status !== "active") return { project: null };
    const project = yield* (yield* ProjectRepository).get(source.projectId).pipe(Effect.option);
    return {
      project: project._tag === "Some" ? { id: project.value.id, name: project.value.name } : null,
    };
  });

/** MCP guard for `ticket_get_prompt`: a prompt asked on a ticket, read only by who reaches it. */
export const guardPromptAccess = (promptId: string, caller: Pick<McpCaller, "id">) =>
  Effect.gen(function* () {
    const prompt = yield* getPrompt({ promptId });
    if (prompt.ticketId === null) {
      return yield* new WorkerUnauthorized({
        workerId: caller.id,
        message: "This question wasn't asked on a ticket.",
      });
    }
    yield* guardTicketAccess(prompt.ticketId, caller);
  });
