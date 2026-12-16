import type {
  Api,
  AssistantMessageEvent,
  Context as ChatContext,
  Model,
} from "@earendil-works/pi-ai";
import { ChatAckError, ChatAcknowledger } from "@project-os/core";
import { CHAT_ACK_INSTRUCTIONS, chatAckRequest } from "@project-os/system-prompts";
import { Effect, Layer, Stream } from "effect";

/** The slice of pi-ai `Models` the acknowledger needs. */
export interface StreamClient {
  readonly streamSimple: (
    model: Model<Api>,
    context: ChatContext,
  ) => AsyncIterable<AssistantMessageEvent>;
}

const failure = (message: string) => new ChatAckError({ message });

/** A chat model behind the `ChatAcknowledger` port: one streamed completion per message. */
export const makeChatAcknowledger = (input: {
  readonly client: StreamClient;
  readonly model: Model<Api>;
}) =>
  Layer.succeed(ChatAcknowledger, {
    stream: (request) =>
      Stream.suspend(() =>
        Stream.fromAsyncIterable(
          input.client.streamSimple(input.model, {
            systemPrompt: CHAT_ACK_INSTRUCTIONS,
            messages: [{ role: "user", content: chatAckRequest(request), timestamp: Date.now() }],
          }),
          (e) => failure(e instanceof Error ? e.message : String(e)),
        ),
      ).pipe(
        Stream.mapEffect((event) =>
          event.type === "error"
            ? Effect.fail(failure(event.error.errorMessage ?? `acknowledgement ${event.reason}`))
            : Effect.succeed(event.type === "text_delta" ? event.delta : ""),
        ),
        Stream.filter((text) => text !== ""),
      ),
  });
