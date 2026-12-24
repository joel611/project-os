// Reads a person's Gmail inbox, read-only. Plain `fetch` and plain data: the Coordinator wraps
// it in the `EmailSource` port, so this package depends on nothing but the wire types.

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

/** Mail Gmail files away from the inbox proper: never read. */
const SKIPPED_LABELS = new Set([
  "SPAM",
  "TRASH",
  "DRAFT",
  "SENT",
  "CATEGORY_PROMOTIONS",
  "CATEGORY_SOCIAL",
]);

export interface GmailMessage {
  readonly messageId: string;
  readonly threadId: string;
  readonly fromName: string | null;
  readonly fromAddress: string;
  readonly subject: string;
  readonly body: string;
  readonly receivedAt: string;
}

/** One line of the person's mailbox: no body. */
export interface GmailSummary {
  readonly messageId: string;
  readonly threadId: string;
  readonly fromName: string | null;
  readonly fromAddress: string;
  readonly subject: string;
  readonly snippet: string;
  readonly receivedAt: string;
}

/** `reconnect` when the token is refused or lacks the scope: the person has to link Gmail again. */
export class GmailError extends Error {
  constructor(
    message: string,
    readonly reconnect: boolean,
  ) {
    super(message);
    this.name = "GmailError";
  }
}

interface Part {
  readonly mimeType?: string;
  readonly body?: { readonly data?: string };
  readonly parts?: ReadonlyArray<Part>;
  readonly headers?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

interface FullMessage {
  readonly id: string;
  readonly threadId: string;
  readonly labelIds?: ReadonlyArray<string>;
  readonly internalDate?: string;
  readonly snippet?: string;
  readonly payload?: Part;
}

const decode = (data: string): string =>
  new TextDecoder().decode(
    Uint8Array.from(atob(data.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)),
  );

const stripHtml = (html: string): string =>
  html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ");

const find = (part: Part, mime: string): string | undefined => {
  if (part.mimeType === mime && part.body?.data) return decode(part.body.data);
  for (const child of part.parts ?? []) {
    const found = find(child, mime);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** The readable text of a message: its plain-text part, else its HTML part with tags removed. */
export const bodyOf = (payload: Part): string => {
  const plain = find(payload, "text/plain");
  if (plain !== undefined) return plain;
  const html = find(payload, "text/html");
  return html === undefined ? "" : stripHtml(html);
};

/** `Dana <dana@x.test>`, `"Dana, A" <dana@x.test>` or a bare address. */
export const parseFrom = (value: string): { name: string | null; address: string } => {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value);
  if (!match) return { name: null, address: value.trim() };
  const name = match[1]!.trim();
  return { name: name === "" ? null : name, address: match[2]!.trim() };
};

const header = (payload: Part, name: string): string =>
  payload.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "";

/** The label choice that reads the whole inbox (any other value is a Gmail label id). */
export const ALL_MAIL = "all";

export interface GmailLabel {
  readonly id: string;
  readonly name: string;
}

export interface GmailReader {
  /**
   * Without a cursor, reads nothing and returns the mailbox's present as the cursor. With one,
   * returns the mail added since, at most about `limit`, and a cursor just past it. `label` is
   * `all` (the inbox) or one Gmail label id: only mail with that label is read, whether it
   * arrived with it or got it later.
   */
  readonly sync: (input: {
    readonly token: string;
    readonly label: string;
    readonly cursor: string | null;
    readonly limit: number;
  }) => Promise<{ readonly messages: ReadonlyArray<GmailMessage>; readonly cursor: string }>;
  /**
   * The newest mail with `label` (`all` is the inbox), a page at a time, as the person would
   * see it in Gmail. Nothing is kept. `next` is the token for the following page, or null.
   */
  readonly list: (input: {
    readonly token: string;
    readonly label: string;
    readonly limit: number;
    readonly page: string | null;
  }) => Promise<{ readonly messages: ReadonlyArray<GmailSummary>; readonly next: string | null }>;
  /** One message with its text, or null when Gmail no longer has it. */
  readonly get: (token: string, messageId: string) => Promise<GmailMessage | null>;
  /** The person's own labels, plus Starred and Important, by name. */
  readonly labels: (token: string) => Promise<ReadonlyArray<GmailLabel>>;
}

export const createGmailReader = (
  options: { readonly fetch?: (input: string, init?: RequestInit) => Promise<Response> } = {},
): GmailReader => {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));

  /** The JSON answer, or null when Gmail has nothing there (404). */
  const get = async <T>(token: string, path: string): Promise<T | null> => {
    const response = await doFetch(`${API}${path}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (response.status === 401 || response.status === 403) {
      throw new GmailError(`Gmail refused the token (${response.status})`, true);
    }
    if (response.status === 404) return null;
    if (!response.ok) throw new GmailError(`Gmail answered ${response.status}`, false);
    return (await response.json()) as T;
  };

  const profile = async (token: string) => {
    const body = await get<{ historyId: string }>(token, "/profile");
    if (!body) throw new GmailError("Gmail has no profile for this account", false);
    return body.historyId;
  };

  const from = (message: FullMessage & { readonly payload: Part }) =>
    parseFrom(header(message.payload, "from"));
  const receivedOf = (message: FullMessage) =>
    new Date(Number(message.internalDate ?? Date.now())).toISOString();

  return {
    list: async ({ token, label, limit, page }) => {
      const all = label === ALL_MAIL;
      const skipped = new Set([...SKIPPED_LABELS].filter((l) => l !== label));
      const query = new URLSearchParams({
        labelIds: all ? "INBOX" : label,
        maxResults: String(limit),
        ...(page === null ? {} : { pageToken: page }),
      });
      const found = await get<{
        messages?: ReadonlyArray<{ id: string }>;
        nextPageToken?: string;
      }>(token, `/messages?${query}`);
      const messages: GmailSummary[] = [];
      for (const { id } of found?.messages ?? []) {
        const meta = new URLSearchParams({ format: "metadata" });
        meta.append("metadataHeaders", "From");
        meta.append("metadataHeaders", "Subject");
        const message = await get<FullMessage>(token, `/messages/${id}?${meta}`);
        // Deleted since the list was made, or filed away from the inbox proper.
        if (!message?.payload || message.labelIds?.some((l) => skipped.has(l))) continue;
        const sender = from({ ...message, payload: message.payload });
        messages.push({
          messageId: message.id,
          threadId: message.threadId,
          fromName: sender.name,
          fromAddress: sender.address,
          subject: header(message.payload, "subject"),
          snippet: message.snippet ?? "",
          receivedAt: receivedOf(message),
        });
      }
      return { messages, next: found?.nextPageToken ?? null };
    },
    get: async (token, messageId) => {
      const message = await get<FullMessage>(
        token,
        `/messages/${encodeURIComponent(messageId)}?format=full`,
      );
      if (!message?.payload) return null;
      const sender = from({ ...message, payload: message.payload });
      return {
        messageId: message.id,
        threadId: message.threadId,
        fromName: sender.name,
        fromAddress: sender.address,
        subject: header(message.payload, "subject"),
        body: bodyOf(message.payload),
        receivedAt: receivedOf(message),
      };
    },
    labels: async (token) => {
      const body = await get<{
        labels?: ReadonlyArray<{ id: string; name: string; type?: string }>;
      }>(token, "/labels");
      return (body?.labels ?? [])
        .filter((l) => l.type === "user" || l.id === "STARRED" || l.id === "IMPORTANT")
        .map((l) => ({ id: l.id, name: l.type === "user" ? l.name : l.name.toLowerCase() }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    sync: async ({ token, label, cursor, limit }) => {
      if (cursor === null) return { messages: [], cursor: await profile(token) };
      const all = label === ALL_MAIL;
      // Mail the person chose by label is read even if Gmail would file it under Promotions.
      const skipped = new Set([...SKIPPED_LABELS].filter((l) => l !== label));

      const ids: string[] = [];
      let next = cursor;
      let page: string | undefined;
      let done = false;
      while (!done) {
        const query = new URLSearchParams({
          startHistoryId: cursor,
          historyTypes: "messageAdded",
          labelId: all ? "INBOX" : label,
          maxResults: "100",
          ...(page ? { pageToken: page } : {}),
        });
        // A label put on mail after it arrived (a filter, or by hand) is news too.
        if (!all) query.append("historyTypes", "labelAdded");
        const body = await get<{
          history?: ReadonlyArray<{
            id: string;
            messagesAdded?: ReadonlyArray<{ message: { id: string } }>;
            labelsAdded?: ReadonlyArray<{
              message: { id: string };
              labelIds?: ReadonlyArray<string>;
            }>;
          }>;
          nextPageToken?: string;
          historyId?: string;
        }>(token, `/history?${query}`);
        // Too old for Gmail to remember: start again from now, losing what came in between.
        if (!body) return { messages: [], cursor: await profile(token) };
        for (const record of body.history ?? []) {
          if (ids.length >= limit) {
            done = true;
            break;
          }
          for (const added of record.messagesAdded ?? []) {
            if (!ids.includes(added.message.id)) ids.push(added.message.id);
          }
          for (const added of record.labelsAdded ?? []) {
            if (added.labelIds?.includes(label) && !ids.includes(added.message.id)) {
              ids.push(added.message.id);
            }
          }
          next = record.id;
        }
        page = body.nextPageToken;
        if (!page && !done) {
          next = body.historyId ?? next;
          done = true;
        }
      }

      const messages: GmailMessage[] = [];
      for (const id of ids) {
        const message = await get<FullMessage>(token, `/messages/${id}?format=full`);
        // Deleted since it arrived.
        if (!message?.payload) continue;
        if (message.labelIds?.some((l) => skipped.has(l))) continue;
        // Labelled mail that has since lost the label is not what the person chose.
        if (!all && !message.labelIds?.includes(label)) continue;
        const from = parseFrom(header(message.payload, "from"));
        messages.push({
          messageId: message.id,
          threadId: message.threadId,
          fromName: from.name,
          fromAddress: from.address,
          subject: header(message.payload, "subject"),
          body: bodyOf(message.payload),
          receivedAt: new Date(Number(message.internalDate ?? Date.now())).toISOString(),
        });
      }
      return { messages, cursor: next };
    },
  };
};
