import type { ChatMessage, ChatView } from "@project-os/contracts";
import { describe, expect, it } from "vite-plus/test";
import { nextDraft, shownDraft, THINKING, withMessage } from "./send.ts";

const message = (id: string, role: ChatMessage["role"] = "member"): ChatMessage => ({
  id,
  ticketId: "t1",
  role,
  content: id,
  createdAt: "2026-12-17T00:00:00.000Z",
});
const chat = (messages: ChatMessage[]) => ({ ticket: {}, messages }) as unknown as ChatView;

describe("chat send drafts", () => {
  it("thinks, then fills in the acknowledgement chunk by chunk, and ends at finish", () => {
    const routed = nextDraft(THINKING, { type: "data-chat", data: chat([]) });
    expect(routed).toBe(THINKING);
    const started = nextDraft(routed, { type: "start", messageId: "a1" });
    expect(started).toEqual({ id: "a1", text: "" });
    const written = [
      { type: "text-start", id: "a1" } as const,
      { type: "text-delta", id: "a1", delta: "On " } as const,
      { type: "text-delta", id: "a1", delta: "it." } as const,
      { type: "text-end", id: "a1" } as const,
    ].reduce(nextDraft, started);
    expect(written).toEqual({ id: "a1", text: "On it." });
    expect(nextDraft(written, { type: "finish" })).toBeNull();
  });

  it("has no draft for text that comes without one", () => {
    expect(nextDraft(null, { type: "text-delta", id: "a1", delta: "late" })).toBeNull();
    expect(nextDraft(undefined, { type: "text-end", id: "a1" })).toBeNull();
  });

  it("stops drawing the draft once the saved acknowledgement is in the chat", () => {
    const draft = { id: "a1", text: "On it" };
    expect(shownDraft(draft, [message("m1")])).toBe(draft);
    expect(shownDraft(draft, [message("m1"), message("a1", "coordinator")])).toBeNull();
    expect(shownDraft(THINKING, [message("m1")])).toBe(THINKING);
    expect(shownDraft(undefined, [])).toBeNull();
  });

  it("adds a message once, however many ways it arrives", () => {
    const one = withMessage(chat([]), message("m1"));
    expect(one.messages.map((m) => m.id)).toEqual(["m1"]);
    expect(withMessage(one, message("m1"))).toBe(one);
  });
});
