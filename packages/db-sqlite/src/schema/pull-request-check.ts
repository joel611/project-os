import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { tickets } from "./ticket.ts";

/**
 * Completed tickets whose Worker reported a PR, each with its next check. The
 * `pull_request_checks_enroll` trigger (in this table's migration) adds a ticket when it
 * completes and drops it when it leaves `completed`.
 */
export const pullRequestChecks = sqliteTable(
  "pull_request_checks",
  {
    ticketId: text("ticket_id")
      .primaryKey()
      .references(() => tickets.id, { onDelete: "cascade" }),
    /** Epoch ms of the next check. 0 = at once. */
    dueAt: integer("due_at").notNull(),
    /** Checks claimed so far; each one doubles the wait before the next. */
    checks: integer("checks").notNull(),
  },
  (t) => [index("pull_request_checks_due_idx").on(t.dueAt)],
);
