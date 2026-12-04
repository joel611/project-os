import type { AssistantMessage } from "@earendil-works/pi-ai";
import { WikiMaintainer } from "@project-os/core";
import { KB_INGEST_INSTRUCTIONS, KB_LINT_INSTRUCTIONS } from "@project-os/system-prompts";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { makeWikiMaintainer, newModels, parseKbAnswer } from "./index.ts";

const context = {
  projectName: "Acme",
  projectContext: "",
  schema: "",
  pages: [],
  others: [],
  canRead: true,
};

const answering = (
  text: string,
  stopReason: AssistantMessage["stopReason"] = "stop",
  extra: Partial<AssistantMessage> & { throws?: unknown } = {},
) => {
  const models = newModels();
  const model = models.getModel("openrouter", "anthropic/claude-sonnet-4.5")!;
  const requests: any[] = [];
  const client = {
    completeSimple: async (_m: unknown, ctx: unknown): Promise<AssistantMessage> => {
      requests.push(ctx);
      if ("throws" in extra) throw extra.throws;
      return {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "hmm" },
          { type: "text", text },
        ],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {} as AssistantMessage["usage"],
        stopReason,
        timestamp: 0,
        ...extra,
      };
    },
  };
  const layer = makeWikiMaintainer({ client, model });
  return {
    requests,
    ingest: Effect.flatMap(WikiMaintainer, (w) =>
      w.ingest({ ...context, entries: [{ id: "e1", type: "note", title: "T", content: "C" }] }),
    ).pipe(Effect.provide(layer)),
    lint: Effect.flatMap(WikiMaintainer, (w) => w.lint(context)).pipe(Effect.provide(layer)),
  };
};

const ANSWER =
  '```json\n{"reason":"new topic","edits":[{"slug":"billing","title":"Billing","summary":"s","body":"b"}]}\n```';

describe("wiki maintainer", () => {
  it("reads an ingest answer and uses the ingest instructions", async () => {
    const t = answering(ANSWER);
    expect((await Effect.runPromise(t.ingest)).edits[0]?.slug).toBe("billing");
    expect(t.requests[0].systemPrompt).toBe(KB_INGEST_INSTRUCTIONS);
    expect(t.requests[0].messages[0].content).toContain("[e1] (note) T: C");
  });

  it("reads a lint answer and uses the lint instructions", async () => {
    const t = answering('{"reason":"","edits":[]}');
    expect(await Effect.runPromise(t.lint)).toEqual({ reason: "", edits: [] });
    expect(t.requests[0].systemPrompt).toBe(KB_LINT_INSTRUCTIONS);
  });

  it("fails with KbMaintainerError on a bad answer, provider error or throw", async () => {
    const bad = await Effect.runPromise(Effect.flip(answering("nothing").ingest));
    expect(bad._tag).toBe("KbMaintainerError");
    expect((await Effect.runPromise(Effect.flip(answering("", "error").lint))).message).toBe(
      "knowledge base error",
    );
    expect(
      (
        await Effect.runPromise(
          Effect.flip(answering("", "error", { errorMessage: "rate limited" }).lint),
        )
      ).message,
    ).toBe("rate limited");
    expect(
      (await Effect.runPromise(Effect.flip(answering("", "stop", { throws: "closed" }).lint)))
        .message,
    ).toBe("closed");
  });

  it("parses around a code fence", () => {
    expect(parseKbAnswer(ANSWER).reason).toBe("new topic");
  });

  it("reads a request to read pages, and leaves out an empty one", () => {
    expect(parseKbAnswer('{"read":["billing"]}')).toEqual({
      reason: "",
      edits: [],
      read: ["billing"],
    });
    expect(parseKbAnswer('{"read":[]}')).toEqual({ reason: "", edits: [] });
  });
});
