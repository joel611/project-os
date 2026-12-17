import type { AssistantMessageEvent } from "@earendil-works/pi-ai";
import { ChatAcknowledger } from "@project-os/core";
import { CHAT_ACK_INSTRUCTIONS, chatAckRequest } from "@project-os/system-prompts";
import { Effect, Stream } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { makeChatAcknowledger, newModels } from "./index.ts";

const request = { projectName: "Acme", content: "digest this email", followUp: false };

/** A chat model that streams `events`; records each request. */
const streaming = (events: ReadonlyArray<Partial<AssistantMessageEvent>>, throws?: Error) => {
  const model = newModels().getModel("openrouter", "anthropic/claude-sonnet-4.5")!;
  const requests: unknown[] = [];
  const client = {
    async *streamSimple(_m: unknown, context: unknown) {
      requests.push(context);
      for (const event of events) yield event as AssistantMessageEvent;
      if (throws) throw throws;
    },
  };
  const run = Effect.runPromise(
    Effect.flatMap(ChatAcknowledger, (a) =>
      Stream.runCollect(a.stream(request)).pipe(Effect.map((chunks) => [...chunks])),
    ).pipe(Effect.provide(makeChatAcknowledger({ client, model })), Effect.result),
  );
  return { run, requests };
};

describe("makeChatAcknowledger", () => {
  it("streams only the text the model writes, from the acknowledgement prompt", async () => {
    const { run, requests } = streaming([
      { type: "start" },
      { type: "text_delta", delta: "On it: " },
      { type: "thinking_delta", delta: "hmm" },
      { type: "text_delta", delta: "digesting the email." },
      { type: "done", reason: "stop" },
    ]);
    const result = await run;
    expect(result._tag === "Success" && result.success).toEqual([
      "On it: ",
      "digesting the email.",
    ]);
    expect(requests[0]).toMatchObject({
      systemPrompt: CHAT_ACK_INSTRUCTIONS,
      messages: [{ role: "user", content: chatAckRequest(request) }],
    });
  });

  it("fails with the provider's message when the model errors", async () => {
    const error = { errorMessage: "rate limited" } as never;
    const result = await streaming([
      { type: "text_delta", delta: "On" },
      { type: "error", reason: "error", error },
    ]).run;
    expect(result._tag === "Failure" && result.failure).toMatchObject({
      _tag: "ChatAckError",
      message: "rate limited",
    });
  });

  it("names the stop reason when the error carries no message", async () => {
    const result = await streaming([{ type: "error", reason: "aborted", error: {} as never }]).run;
    expect(result._tag === "Failure" && result.failure.message).toBe("acknowledgement aborted");
  });

  it("fails when the request itself throws", async () => {
    const result = await streaming([], new Error("no OPENROUTER_API_KEY")).run;
    expect(result._tag === "Failure" && result.failure.message).toBe("no OPENROUTER_API_KEY");
  });

  it("fails with a thrown non-Error as text", async () => {
    const model = newModels().getModel("openrouter", "anthropic/claude-sonnet-4.5")!;
    const client = {
      // oxlint-disable-next-line require-yield
      async *streamSimple(): AsyncGenerator<AssistantMessageEvent> {
        throw "offline";
      },
    };
    const result = await Effect.runPromise(
      Effect.flatMap(ChatAcknowledger, (a) => Stream.runDrain(a.stream(request))).pipe(
        Effect.provide(makeChatAcknowledger({ client, model })),
        Effect.result,
      ),
    );
    expect(result._tag === "Failure" && result.failure.message).toBe("offline");
  });
});
