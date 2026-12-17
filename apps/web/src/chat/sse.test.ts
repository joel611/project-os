import { describe, expect, it } from "vite-plus/test";
import { followSse, parseSse, readSse } from "./sse.ts";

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

  it("drops the AI SDK's [DONE] terminator", () => {
    expect(parseSse('data: {"type":"finish"}\n\ndata: [DONE]\n\n').frames).toEqual([
      { event: "message", data: { type: "finish" } },
    ]);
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

  it("ends a stream that goes silent for idleMs, so a half-open connection can be reopened", async () => {
    let cancelled = false;
    const silent = new Response(
      new ReadableStream({
        start: (c) => c.enqueue(new TextEncoder().encode('event: snapshot\ndata: {"n":1}\n\n')),
        cancel: () => {
          cancelled = true;
        },
      }),
    );
    const seen: unknown[] = [];
    await readSse(silent, (f) => seen.push(f.data), 20);
    expect(seen).toEqual([{ n: 1 }]);
    expect(cancelled).toBe(true);
  });
});

describe("followSse", () => {
  /** Answers each `open` with the next item; aborts once they run out. */
  const scripted = (answers: Array<Response | Error>) => {
    const controller = new AbortController();
    const waits: number[] = [];
    let opens = 0;
    const open = async () => {
      opens++;
      const next = answers.shift();
      if (next === undefined) {
        controller.abort();
        throw new Error("aborted");
      }
      if (next instanceof Error) throw next;
      return next;
    };
    const wait = async (ms: number) => {
      waits.push(ms);
    };
    return { open, wait, signal: controller.signal, waits, opens: () => opens };
  };

  it("opens the stream again when it ends, so the next snapshot catches the page up", async () => {
    const s = scripted([
      streamOf(['event: snapshot\ndata: {"n":1}\n\n']),
      streamOf(['event: snapshot\ndata: {"n":2}\n\n']),
    ]);
    const seen: unknown[] = [];
    await followSse(s.open, (f) => seen.push(f.data), s.signal, s.wait);
    expect(seen).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("waits longer after each failure, up to 30s, and starts over once a stream connects", async () => {
    const down = () => new Error("offline");
    const s = scripted([
      down(),
      new Response("", { status: 503 }),
      down(),
      down(),
      down(),
      down(),
      down(),
      streamOf([]),
      down(),
    ]);
    await followSse(s.open, () => {}, s.signal, s.wait);
    expect(s.waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 1_000, 2_000]);
  });

  it("stops for good on a 4xx answer", async () => {
    const s = scripted([new Response("", { status: 404 }), streamOf([])]);
    await followSse(s.open, () => {}, s.signal, s.wait);
    expect(s.opens()).toBe(1);
    expect(s.waits).toEqual([]);
  });

  it("stops waiting to retry as soon as the page is left", async () => {
    const controller = new AbortController();
    const open = async (): Promise<Response> => {
      setTimeout(() => controller.abort(), 10);
      throw new Error("offline");
    };
    const started = Date.now();
    await followSse(open, () => {}, controller.signal);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("does not open again once aborted", async () => {
    const controller = new AbortController();
    let opens = 0;
    const open = async () => {
      opens++;
      controller.abort();
      return streamOf([]);
    };
    await followSse(
      open,
      () => {},
      controller.signal,
      async () => {},
    );
    expect(opens).toBe(1);
  });
});
