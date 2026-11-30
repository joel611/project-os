import {
  TERMINAL_STATUSES,
  type Ticket,
  type TicketEvent,
  type TicketStatus,
  type TicketThread,
} from "@project-os/contracts";
import { Data, Effect } from "effect";

export type { Ticket, TicketEvent, TicketStatus, TicketThread };
export { TERMINAL_STATUSES };

export class TicketNotFound extends Data.TaggedError("TicketNotFound")<{
  readonly ticketId: string;
}> {}

export class InvalidTransition extends Data.TaggedError("InvalidTransition")<{
  readonly ticketId: string;
  readonly from: TicketStatus;
  readonly to: TicketStatus;
}> {}

/** Claim failed: ticket is not `assigned`, or is assigned to a different worker. */
export class ClaimConflict extends Data.TaggedError("ClaimConflict")<{
  readonly ticketId: string;
  readonly workerId: string;
  readonly status: TicketStatus;
  readonly assignedTo: string | null;
}> {}

export const ACTIVE_STATUSES: ReadonlyArray<TicketStatus> = [
  "open",
  "assigned",
  "in_progress",
  "blocked",
];

/** Statuses in which a Worker is still working its ticket, so may act as the requester. */
export const WORKING_STATUSES: ReadonlyArray<TicketStatus> = ["assigned", "in_progress", "blocked"];

const TRANSITIONS: Readonly<Record<TicketStatus, ReadonlyArray<TicketStatus>>> = {
  open: ["assigned", "failed", "cancelled"],
  assigned: ["in_progress", "failed", "cancelled", "stopped"],
  in_progress: ["blocked", "completed", "failed", "cancelled", "stopped"],
  blocked: ["in_progress", "failed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
  stopped: [],
};

export const isTerminal = (status: TicketStatus): boolean => TERMINAL_STATUSES.includes(status);

export const canTransition = (from: TicketStatus, to: TicketStatus): boolean =>
  TRANSITIONS[from].includes(to);

export const nextStatuses = (from: TicketStatus): ReadonlyArray<TicketStatus> => TRANSITIONS[from];

/** Move a ticket to `to`, stamping timestamps. `at` is an ISO string. */
export const transitionTicket = (
  ticket: Ticket,
  to: TicketStatus,
  at: string,
  extra?: { readonly result?: unknown; readonly error?: string | null },
): Effect.Effect<Ticket, InvalidTransition> =>
  canTransition(ticket.status, to)
    ? Effect.succeed({
        ...ticket,
        status: to,
        result: extra?.result !== undefined ? extra.result : ticket.result,
        error: extra?.error !== undefined ? extra.error : ticket.error,
        assignedAt: to === "assigned" ? at : ticket.assignedAt,
        startedAt: to === "in_progress" && ticket.startedAt === null ? at : ticket.startedAt,
        completedAt: isTerminal(to) ? at : ticket.completedAt,
        lastActivityAt: at,
        updatedAt: at,
      })
    : Effect.fail(new InvalidTransition({ ticketId: ticket.id, from: ticket.status, to }));

/** Assign an open ticket to a worker (open → assigned). */
export const assignTicket = (
  ticket: Ticket,
  worker: { readonly workerId: string; readonly workerType: NonNullable<Ticket["workerType"]> },
  at: string,
): Effect.Effect<Ticket, InvalidTransition> =>
  Effect.map(transitionTicket(ticket, "assigned", at), (t) => ({
    ...t,
    workerId: worker.workerId,
    workerType: worker.workerType,
  }));

/**
 * Release: `assigned → open`, taking the ticket back from `workerId` so it is Queued again.
 * Only the assignee's own `assigned` ticket can be released; once claimed it is the worker's.
 */
export const releaseTicket = (
  ticket: Ticket,
  workerId: string,
  at: string,
): Effect.Effect<Ticket, InvalidTransition> =>
  ticket.status === "assigned" && ticket.workerId === workerId
    ? Effect.succeed({
        ...ticket,
        status: "open" as const,
        workerType: null,
        workerId: null,
        assignedAt: null,
        lastActivityAt: at,
        updatedAt: at,
      })
    : Effect.fail(new InvalidTransition({ ticketId: ticket.id, from: ticket.status, to: "open" }));

/**
 * Reassign: an Operator hands an active ticket (`open | assigned | in_progress | blocked`) to
 * another worker. It goes back to `assigned` for that worker to claim, its run start cleared, so
 * a stuck worker's ticket can be picked up by a new one. Fails on a finished ticket or the same
 * worker.
 */
export const reassignTicket = (
  ticket: Ticket,
  worker: { readonly workerId: string; readonly workerType: NonNullable<Ticket["workerType"]> },
  at: string,
): Effect.Effect<Ticket, InvalidTransition> =>
  ACTIVE_STATUSES.includes(ticket.status) && ticket.workerId !== worker.workerId
    ? Effect.succeed({
        ...ticket,
        status: "assigned" as const,
        workerId: worker.workerId,
        workerType: worker.workerType,
        assignedAt: at,
        startedAt: null,
        lastActivityAt: at,
        updatedAt: at,
      })
    : Effect.fail(
        new InvalidTransition({ ticketId: ticket.id, from: ticket.status, to: "assigned" }),
      );

/**
 * Statuses a follow-up in the ticket's thread can reopen: finished ones, and `blocked`, whose
 * Worker ended its session waiting for that follow-up. `cancelled` stays closed.
 */
export const REOPENABLE_STATUSES: ReadonlyArray<TicketStatus> = [
  "completed",
  "failed",
  "blocked",
  "stopped",
];

export const canReopen = (status: TicketStatus): boolean => REOPENABLE_STATUSES.includes(status);

/**
 * Reopen: `completed | failed | blocked → open`, for a follow-up in the ticket's thread (or a
 * button answer on a blocked one). The ticket goes back to Queued with no worker, its last run
 * cleared (the run's events stay), so it is placed again like a new one, keeping its `createdAt`.
 */
export const reopenTicket = (
  ticket: Ticket,
  at: string,
): Effect.Effect<Ticket, InvalidTransition> =>
  canReopen(ticket.status)
    ? Effect.succeed({
        ...ticket,
        status: "open" as const,
        workerType: null,
        workerId: null,
        result: null,
        error: null,
        assignedAt: null,
        startedAt: null,
        completedAt: null,
        lastActivityAt: at,
        updatedAt: at,
      })
    : Effect.fail(new InvalidTransition({ ticketId: ticket.id, from: ticket.status, to: "open" }));

/**
 * Claim: the atomic `assigned → in_progress` transition. Only the assigned worker may claim,
 * and only from `assigned`. Repositories must apply this atomically.
 */
export const claimTicket = (
  ticket: Ticket,
  workerId: string,
  at: string,
): Effect.Effect<Ticket, ClaimConflict> =>
  ticket.status === "assigned" && ticket.workerId === workerId
    ? Effect.succeed({
        ...ticket,
        status: "in_progress" as const,
        startedAt: at,
        lastActivityAt: at,
        updatedAt: at,
      })
    : Effect.fail(
        new ClaimConflict({
          ticketId: ticket.id,
          workerId,
          status: ticket.status,
          assignedTo: ticket.workerId,
        }),
      );
