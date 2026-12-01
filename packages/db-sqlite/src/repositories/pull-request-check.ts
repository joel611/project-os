import type { PullRequestChecks } from "@project-os/core";
import { asc, eq, inArray, lte, sql } from "drizzle-orm";
import { Effect } from "effect";
import { pullRequestChecks } from "../schema/index.ts";
import { q, type SqliteDb } from "./db.ts";

type Impl = (typeof PullRequestChecks)["Service"];

export const makePullRequestCheckRepository = (db: SqliteDb): Impl => ({
  // One UPDATE, so two runs never claim the same ticket. The exponent stops at 20, past any
  // sensible cap, so the shift can't overflow.
  claimDue: ({ now, limit, firstWaitMs, maxWaitMs }) =>
    q(() =>
      db
        .update(pullRequestChecks)
        .set({
          dueAt: sql`${now} + min(${maxWaitMs}, ${firstWaitMs} << min(${pullRequestChecks.checks}, 20))`,
          checks: sql`${pullRequestChecks.checks} + 1`,
        })
        .where(
          inArray(
            pullRequestChecks.ticketId,
            db
              .select({ ticketId: pullRequestChecks.ticketId })
              .from(pullRequestChecks)
              .where(lte(pullRequestChecks.dueAt, now))
              .orderBy(asc(pullRequestChecks.dueAt))
              .limit(limit),
          ),
        )
        .returning({ ticketId: pullRequestChecks.ticketId }),
    ).pipe(Effect.map((rows) => rows.map((row) => row.ticketId))),
  finish: (ticketId) =>
    q(() => db.delete(pullRequestChecks).where(eq(pullRequestChecks.ticketId, ticketId))).pipe(
      Effect.asVoid,
    ),
});
