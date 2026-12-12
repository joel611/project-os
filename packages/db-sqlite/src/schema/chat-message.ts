import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { tickets } from "./ticket.ts";

/** What was said in a member's private chat. A chat is a Ticket's thread, so rows hang off it. */
export const chatMessages = sqliteTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    ticketId: text("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["member", "coordinator"] }).notNull(),
    content: text("content").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("chat_messages_ticket_idx").on(t.ticketId, t.createdAt)],
);
