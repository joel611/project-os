import { Effect, Option } from "effect";
import { ACTIVE_STATUSES, WorkerUnauthorized } from "../../domain/index.ts";
import { TicketRepository } from "../ports/index.ts";
import { guardTicketAccess, type McpCaller } from "./personal-workers.ts";
import { getPrompt } from "./prompts.ts";

/**
 * MCP guard for project tools (memory, sources): the caller must hold an unfinished ticket
 * (assigned, in progress or blocked) in `projectId`. A `ticketId` to link must be one of them.
 */
export const guardProjectAccess = (
  projectId: string,
  caller: Pick<McpCaller, "id">,
  ticketId?: string,
) =>
  Effect.gen(function* () {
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

/** MCP guard for `ticket_get_prompt`: a prompt asked on a ticket, read only by who reaches it. */
export const guardPromptAccess = (promptId: string, caller: Pick<McpCaller, "id">) =>
  Effect.gen(function* () {
    const prompt = yield* getPrompt({ promptId }).pipe(Effect.option);
    // A missing prompt is the tool's own error to report.
    if (Option.isNone(prompt)) return;
    if (prompt.value.ticketId === null) {
      return yield* new WorkerUnauthorized({
        workerId: caller.id,
        message: "This question wasn't asked on a ticket.",
      });
    }
    yield* guardTicketAccess(prompt.value.ticketId, caller);
  });
