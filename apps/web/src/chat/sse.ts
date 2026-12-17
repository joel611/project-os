/** One server-sent event: its name and the JSON it carried. */
export interface SseFrame {
  readonly event: string;
  readonly data: unknown;
}

/**
 * Splits `buffer` into the complete frames it holds and what is left over (a frame still
 * arriving). Comment lines (`: keepalive`), frames without data and the AI SDK's `[DONE]`
 * terminator are dropped.
 */
export const parseSse = (buffer: string): { frames: SseFrame[]; rest: string } => {
  const parts = buffer.split("\n\n");
  const rest = parts.pop()!;
  const frames: SseFrame[] = [];
  for (const part of parts) {
    let event = "message";
    let data: string | undefined;
    for (const line of part.split("\n")) {
      if (line.startsWith("event: ")) event = line.slice("event: ".length);
      else if (line.startsWith("data: ")) data = line.slice("data: ".length);
    }
    if (data !== undefined && data !== "[DONE]")
      frames.push({ event, data: JSON.parse(data) as unknown });
  }
  return { frames, rest };
};

/**
 * Reads `response` as server-sent events until it ends, calling `onFrame` for each. A read
 * that fails because the caller aborted just ends. So does a stream that sends nothing for
 * `idleMs`: a proxy can keep the browser's side open after the server has gone.
 */
export const readSse = async (
  response: Response,
  onFrame: (frame: SseFrame) => void,
  idleMs = Infinity,
): Promise<void> => {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let idle: ReturnType<typeof setTimeout> | undefined;
  const rearm = () => {
    clearTimeout(idle);
    if (idleMs !== Infinity) idle = setTimeout(() => void reader.cancel(), idleMs);
  };
  try {
    for (;;) {
      rearm();
      const { value, done } = await reader.read();
      if (done) return;
      const parsed = parseSse(buffer + decoder.decode(value, { stream: true }));
      buffer = parsed.rest;
      for (const frame of parsed.frames) onFrame(frame);
    }
  } catch {
    // The caller aborted (the page was left): nothing more to read.
  } finally {
    clearTimeout(idle);
  }
};

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
/** The Coordinator sends a keepalive every second, so this much silence means the stream is dead. */
const STALL_MS = 10_000;

/** Resolves after `ms`, or as soon as `signal` aborts. */
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/**
 * Keeps a server-sent event stream open until `signal` aborts. When the stream fails or ends it
 * is opened again, after a wait that doubles from 1s up to 30s and starts over once a stream
 * connects. A stream silent for 10s counts as ended. The server starts each stream with a
 * snapshot, so a reconnect catches up on what was missed. A 4xx answer (signed out, no such
 * chat) stops for good: asking again gets the same.
 */
export const followSse = async (
  open: (signal: AbortSignal) => Promise<Response>,
  onFrame: (frame: SseFrame) => void,
  signal: AbortSignal,
  wait: (ms: number) => Promise<void> = (ms) => sleep(ms, signal),
): Promise<void> => {
  let delay = FIRST_RETRY_MS;
  while (!signal.aborted) {
    try {
      const response = await open(signal);
      if (response.status >= 400 && response.status < 500) return;
      if (response.ok) {
        delay = FIRST_RETRY_MS;
        await readSse(response, onFrame, STALL_MS);
      }
    } catch {
      // Offline, or the Coordinator went away: try again after the wait.
    }
    if (signal.aborted) return;
    await wait(delay);
    delay = Math.min(delay * 2, MAX_RETRY_MS);
  }
};
