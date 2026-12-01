/**
 * The `kind` of the system event the Coordinator appends once a Worker's PR is merged, or
 * closed without merging.
 */
export const PULL_REQUEST_SETTLED = "pull_request_settled";

/** That event's payload. */
export const pullRequestSettled = (url: string, merged = true) =>
  ({ kind: PULL_REQUEST_SETTLED, url, merged }) as const;

/** Only public GitHub PR URLs, never arbitrary worker-supplied hosts or API paths. */
export const pullRequestLinks = (text: string): string[] => [
  ...new Set(
    Array.from(
      text.matchAll(
        /https:\/\/github\.com\/([a-zA-Z0-9][a-zA-Z0-9-]*)\/([a-zA-Z0-9_][a-zA-Z0-9_.-]*)\/pull\/([1-9]\d*)(?=$|[^\w])/g,
      ),
      (match) => `https://github.com/${match[1]}/${match[2]}/pull/${match[3]}`,
    ),
  ),
];

/**
 * The PRs a ticket's Worker reported in its `result` events, the ones the Coordinator has
 * recorded as merged, and those plus the ones it recorded as closed without merging. Links in
 * comments or other events don't count.
 */
export const ticketPullRequests = (
  events: ReadonlyArray<{
    readonly type: string;
    readonly actor: string;
    readonly body: string;
    readonly payload?: unknown;
  }>,
): {
  readonly links: readonly string[];
  readonly merged: ReadonlySet<string>;
  readonly settled: ReadonlySet<string>;
} => {
  const receipts = events.flatMap((event) => {
    const payload = event.payload as { kind?: unknown; url?: unknown; merged?: unknown } | null;
    return event.actor === "coordinator" &&
      payload?.kind === PULL_REQUEST_SETTLED &&
      typeof payload.merged === "boolean" &&
      typeof payload.url === "string"
      ? [{ url: payload.url, merged: payload.merged }]
      : [];
  });
  return {
    links: pullRequestLinks(
      events
        .filter((event) => event.type === "result" && event.actor === "worker")
        .map((event) => event.body)
        .join("\n"),
    ),
    merged: new Set(receipts.filter((receipt) => receipt.merged).map((receipt) => receipt.url)),
    settled: new Set(receipts.map((receipt) => receipt.url)),
  };
};
