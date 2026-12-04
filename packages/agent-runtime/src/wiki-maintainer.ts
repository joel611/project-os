import type { Api, Context as ChatContext, Model } from "@earendil-works/pi-ai";
import { KbMaintainerError, WikiMaintainer, type KbProposal } from "@project-os/core";
import {
  KB_INGEST_INSTRUCTIONS,
  KB_LINT_INSTRUCTIONS,
  kbIngestRequest,
  kbLintRequest,
} from "@project-os/system-prompts";
import { Effect, Layer, Schema } from "effect";
import type { CompleteClient } from "./channel-digester.ts";

const Answer = Schema.Struct({
  reason: Schema.optionalKey(Schema.String),
  read: Schema.optionalKey(Schema.Array(Schema.String)),
  edits: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        slug: Schema.String,
        title: Schema.String,
        summary: Schema.String,
        body: Schema.String,
      }),
    ),
  ),
});

/** Reads the model's JSON answer, tolerating a code fence or text around the object. */
export const parseKbAnswer = (text: string): KbProposal => {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) throw new Error("no JSON object in the answer");
  const answer = Schema.decodeUnknownSync(Answer)(JSON.parse(text.slice(start, end + 1)));
  return {
    reason: answer.reason ?? "",
    edits: answer.edits ?? [],
    ...(answer.read && answer.read.length > 0 && { read: answer.read }),
  };
};

/** A chat model behind the `WikiMaintainer` port: one completion per ingest or lint. */
export const makeWikiMaintainer = (input: {
  readonly client: CompleteClient;
  readonly model: Model<Api>;
}) => {
  const ask = (systemPrompt: string, request: string) =>
    Effect.tryPromise({
      try: async () => {
        const context: ChatContext = {
          systemPrompt,
          messages: [{ role: "user", content: request, timestamp: Date.now() }],
        };
        const answer = await input.client.completeSimple(input.model, context);
        if (answer.stopReason !== "stop") {
          throw new Error(answer.errorMessage ?? `knowledge base ${answer.stopReason}`);
        }
        return parseKbAnswer(answer.content.map((c) => (c.type === "text" ? c.text : "")).join(""));
      },
      catch: (e) => new KbMaintainerError({ message: e instanceof Error ? e.message : String(e) }),
    });
  return Layer.succeed(WikiMaintainer, {
    ingest: (request) => ask(KB_INGEST_INSTRUCTIONS, kbIngestRequest(request)),
    lint: (request) => ask(KB_LINT_INSTRUCTIONS, kbLintRequest(request)),
  });
};
