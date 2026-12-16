import type { ChatMessage, ChatView } from "@project-os/contracts";
import { describe, expect, it } from "vite-plus/test";
import { draftAfter, grow, shownDraft, THINKING, withMessage } from "./send.ts";

const message = (id: string, role: ChatMessage["role"] = "member"): ChatMessage => ({
  id,
  ticketId: "t1",
  role,
  content: id,
  createdAt: "2026-12-17T00:00:00.000Z",
});
const chat = (messages: ChatMessage[]) => ({ ticket: {}, messages }) as unknown as ChatView;

describe("chat send drafts", () => {
  it("thinks, then fills in the acknowledgement piece by piece", () => {
    const routed = draftAfter({ chat: chat([]), ackId: "a1" });
    expect(routed).toEqual({ id: "a1", text: "" });
    expect(grow(grow(routed, "On "), "it.")).toEqual({ id: "a1", text: "On it." });
  });

  it("drops the draft when no acknowledgement follows, and ignores text after that", () => {
    expect(draftAfter({ chat: chat([]), ackId: null })).toBeNull();
    expect(grow(null, "late")).toBeNull();
    expect(grow(undefined, "late")).toBeNull();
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
