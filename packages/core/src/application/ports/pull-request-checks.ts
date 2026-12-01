import { Context, type Effect } from "effect";

/**
 * The completed tickets whose Worker reported a PR, each waiting for its next check. A ticket
 * joins when it completes and leaves when it is reopened; the store does both itself.
 */
export class PullRequestChecks extends Context.Service<
  PullRequestChecks,
  {
    /**
     * Claims up to `limit` tickets due at `now` (epoch ms), the longest due first, and in the
     * same write moves each one's next check out by `firstWaitMs`, doubled per earlier check, at
     * most `maxWaitMs`. A concurrent claim skips them, and one that fails comes back after the
     * wait.
     */
    readonly claimDue: (options: {
      readonly now: number;
      readonly limit: number;
      readonly firstWaitMs: number;
      readonly maxWaitMs: number;
    }) => Effect.Effect<ReadonlyArray<string>>;
    /** Stops checking a ticket: none of its PRs are left to watch. */
    readonly finish: (ticketId: string) => Effect.Effect<void>;
  }
>()("@project-os/core/PullRequestChecks") {}
