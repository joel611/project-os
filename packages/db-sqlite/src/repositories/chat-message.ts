import type { ChatMessageRepository } from "@project-os/core";
import { asc, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { chatMessages } from "../schema/index.ts";
import { q, type SqliteDb } from "./db.ts";

type Impl = (typeof ChatMessageRepository)["Service"];

export const makeChatMessageRepository = (db: SqliteDb): Impl => ({
  append: (message) => q(() => db.insert(chatMessages).values(message)).pipe(Effect.asVoid),
  list: (ticketId) =>
    q(() =>
      db
        .select()
        .from(chatMessages)
        .where(eq(chatMessages.ticketId, ticketId))
        .orderBy(asc(chatMessages.createdAt), asc(sql`rowid`)),
    ),
});
