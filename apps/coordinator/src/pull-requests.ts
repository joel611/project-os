import {
  ChannelGateway,
  Clock,
  IdGenerator,
  PullRequestChecks,
  TicketRepository,
  UserConnections,
  requesterOf,
} from "@project-os/core";
import { pullRequestSettled, ticketPullRequests } from "@project-os/contracts";
import { Effect } from "effect";

const MINUTE = 60_000;

/**
 * Poll completed workers' results using the latest human requester's GitHub access.
 * `PullRequestChecks` holds the tickets to poll, so a run reads only the few that are due, never
 * every completed ticket. Each check waits twice as long as the last, up to an hour. History is
 * the receipt: a PR recorded as merged or closed without merging is not polled again.
 * Sending precedes the receipt so a failed send retries. A crash between them can duplicate
 * a notice (at-least-once delivery), as with other channel notifications.
 */
export const checkPullRequests = (options: { readonly fetch: typeof fetch }) =>
  Effect.gen(function* () {
    const tickets = yield* TicketRepository;
    const checks = yield* PullRequestChecks;
    const gateway = yield* ChannelGateway;
    const connections = yield* UserConnections;
    const ids = yield* IdGenerator;
    const clock = yield* Clock;
    const due = yield* checks.claimDue({
      now: (yield* clock.now).getTime(),
      limit: 10,
      firstWaitMs: MINUTE,
      maxWaitMs: 60 * MINUTE,
    });
    for (const ticketId of due) {
      yield* Effect.gen(function* () {
        const thread = yield* tickets.findThread(ticketId);
        const events = thread ? yield* tickets.listEvents(ticketId) : [];
        const { links, settled } = ticketPullRequests(events);
        const pending = links.filter((url) => !settled.has(url));
        const person = requesterOf(events);
        // Nothing left to watch, or a legacy ticket with no thread or requester to answer.
        if (!thread || !pending.length || !person) return yield* checks.finish(ticketId);
        // No bot credentials and no /connect nag on an already completed ticket.
        const token = yield* connections.accessToken(person, "github");
        const outcomes = yield* Effect.forEach(pending, (url) =>
          Effect.gen(function* () {
            const [, owner, repo, number] = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url)!;
            const response = yield* Effect.tryPromise(() =>
              options.fetch(`https://api.github.com/repos/${owner}/${repo}/pulls/${number}`, {
                headers: {
                  authorization: `Bearer ${token.accessToken}`,
                  accept: "application/vnd.github+json",
                  "user-agent": "project-os",
                },
                redirect: "error",
                signal: AbortSignal.timeout(10_000),
              }),
            );
            // Access errors, rate limits and transient errors retry on a later check.
            if (!response.ok) return false;
            const pr = yield* Effect.tryPromise(
              () => response.json() as Promise<{ merged?: boolean; state?: string }>,
            );
            const merged = pr.merged === true;
            if (!merged && pr.state !== "closed") return false;
            const body = merged ? `PR merged: ${url}` : `PR closed without merging: ${url}`;
            if (merged) {
              yield* gateway.send({
                channelType: thread.channelType,
                channelId: thread.channelId,
                threadId: thread.threadId,
                content: body,
              });
            }
            yield* tickets.appendEvent({
              id: yield* ids.next,
              ticketId,
              type: "system",
              actor: "coordinator",
              actorId: null,
              body,
              payload: pullRequestSettled(url, merged),
              createdAt: (yield* clock.now).toISOString(),
            });
            return true;
          }).pipe(Effect.catchCause(() => Effect.succeed(false))),
        );
        if (outcomes.every(Boolean)) yield* checks.finish(ticketId);
      }).pipe(Effect.ignoreCause);
    }
  });
