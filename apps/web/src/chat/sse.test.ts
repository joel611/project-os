import { describe, expect, it } from "vite-plus/test";
import { parseSse, readSse } from "./sse.ts";

describe("parseSse", () => {
  it("returns the complete frames and keeps a partial one", () => {
    const { frames, rest } = parseSse(
      'event: snapshot\ndata: {"a":1}\n\n: keepalive\n\ndata: {"b":2}\n\nevent: message\ndata: {"c"',
    );
    expect(frames).toEqual([
      { event: "snapshot", data: { a: 1 } },
      { event: "message", data: { b: 2 } },
    ]);
    expect(rest).toBe('event: message\ndata: {"c"');
  });

  it("has nothing for an empty buffer", () => {
    expect(parseSse("")).toEqual({ frames: [], rest: "" });
  });
});

const streamOf = (chunks: string[], fail = false) => {
  const pending = [...chunks];
  return new Response(
    new ReadableStream({
      pull(controller) {
        const chunk = pending.shift();
        if (chunk !== undefined) controller.enqueue(new TextEncoder().encode(chunk));
        else if (fail) controller.error(new Error("aborted"));
        else controller.close();
      },
    }),
  );
};

describe("readSse", () => {
  it("delivers frames even when one is split across chunks", async () => {
    const seen: unknown[] = [];
    await readSse(streamOf(['event: message\ndata: {"id"', ':"m1"}\n\n']), (f) => seen.push(f));
    expect(seen).toEqual([{ event: "message", data: { id: "m1" } }]);
  });

  it("ends quietly when the read is aborted", async () => {
    const seen: unknown[] = [];
    await readSse(streamOf(['event: status\ndata: {"s":1}\n\n'], true), (f) => seen.push(f));
    expect(seen).toEqual([{ event: "status", data: { s: 1 } }]);
  });
});
