/** One server-sent event: its name and the JSON it carried. */
export interface SseFrame {
  readonly event: string;
  readonly data: unknown;
}

/**
 * Splits `buffer` into the complete frames it holds and what is left over (a frame still
 * arriving). Comment lines (`: keepalive`) and frames without data are dropped.
 */
export const parseSse = (buffer: string): { frames: SseFrame[]; rest: string } => {
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  const frames: SseFrame[] = [];
  for (const part of parts) {
    let event = "message";
    let data: string | undefined;
    for (const line of part.split("\n")) {
      if (line.startsWith("event: ")) event = line.slice("event: ".length);
      else if (line.startsWith("data: ")) data = line.slice("data: ".length);
    }
    if (data !== undefined) frames.push({ event, data: JSON.parse(data) as unknown });
  }
  return { frames, rest };
};

/**
 * Reads `response` as server-sent events until it ends, calling `onFrame` for each. A read
 * that fails because the caller aborted just ends.
 */
export const readSse = async (
  response: Response,
  onFrame: (frame: SseFrame) => void,
): Promise<void> => {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      const parsed = parseSse(buffer + decoder.decode(value, { stream: true }));
      buffer = parsed.rest;
      for (const frame of parsed.frames) onFrame(frame);
    }
  } catch {
    // The caller aborted (the page was left): nothing more to read.
  }
};
