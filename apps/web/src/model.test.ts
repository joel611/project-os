import { TICKET_STATUSES, type Ticket } from "@project-os/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import {
  kbActorLabel,
  CHANGE_STATUS,
  diffLines,
  toSlug,
  wikiLinksToMarkdown,
  wikiLinkTarget,
  normalizeAlias,
  checkSource,
  formatBytes,
  groupSources,
  groupWorkers,
  assignTargets,
  fileSends,
  isShownInline,
  lastSeen,
  newestFirst,
  workerGroup,
  workerName,
  relativeTime,
  confirmPhrase,
  removalNote,
  sourceUrl,
  splitTickets,
  STATUS,
  filterRunEvents,
  readNewChunks,
  runDuration,
  runToJsonl,
} from "./model.ts";

const ticket = (id: string, status: Ticket["status"], lastActivityAt: string): Ticket => ({
  id,
  projectId: "p1",
  status,
  title: id,
  intent: null,
  inputSummary: "",
  priority: null,
  workerType: null,
  workerId: null,
  requester: null,
  result: null,
  error: null,
  createdAt: lastActivityAt,
  assignedAt: null,
  startedAt: null,
  lastActivityAt,
  completedAt: null,
  updatedAt: lastActivityAt,
});

describe("STATUS", () => {
  it("marks completed, failed, cancelled, and stopped as terminal", () => {
    expect(TICKET_STATUSES.filter((s) => STATUS[s].terminal)).toEqual([
      "completed",
      "failed",
      "cancelled",
      "stopped",
    ]);
  });
});

describe("splitTickets", () => {
  it("separates live from finished work, most recent activity first", () => {
    const { active, done } = splitTickets([
      ticket("old-open", "open", "2026-11-01T00:00:00Z"),
      ticket("done", "completed", "2026-11-02T00:00:00Z"),
      ticket("new-running", "in_progress", "2026-11-03T00:00:00Z"),
      ticket("failed", "failed", "2026-11-04T00:00:00Z"),
    ]);
    expect(active.map((t) => t.id)).toEqual(["new-running", "old-open"]);
    expect(done.map((t) => t.id)).toEqual(["failed", "done"]);
  });
});

describe("newestFirst", () => {
  it("orders events newest first and keeps feed order for equal timestamps reversed", () => {
    const ev = (id: string, createdAt: string) => ({ id, createdAt });
    const out = newestFirst([
      ev("a", "2026-01-01T00:00:00Z"),
      ev("b", "2026-01-03T00:00:00Z"),
      ev("c", "2026-01-02T00:00:00Z"),
      ev("d", "2026-01-02T00:00:00Z"),
    ]);
    expect(out.map((e) => e.id)).toEqual(["b", "d", "c", "a"]);
  });

  it("does not mutate its input", () => {
    const input = [{ createdAt: "2026-01-01T00:00:00Z" }, { createdAt: "2026-01-02T00:00:00Z" }];
    newestFirst(input);
    expect(input[0]?.createdAt).toBe("2026-01-01T00:00:00Z");
  });
});

describe("checkSource", () => {
  const existing = [{ type: "github_repo", externalId: "acme/web", alias: "web" }];
  const check = (link: string, alias = "api", description?: string) =>
    checkSource({ link, alias, ...(description === undefined ? {} : { description }) }, existing);

  it("accepts a new source with its normalized alias and trimmed description", () => {
    expect(check("acme/api", " Design Docs ", "  specs  ")).toEqual({
      kind: "ok",
      input: {
        type: "github_repo",
        externalId: "acme/api",
        name: "acme/api",
        alias: "design-docs",
        description: "specs",
      },
    });
  });

  it("drops a blank description", () => {
    expect(check("acme/api", "api", "   ")).toMatchObject({ kind: "ok", input: { alias: "api" } });
    const result = check("acme/api", "api", "   ");
    expect(result.kind === "ok" && "description" in result.input).toBe(false);
  });

  it("flags a source already on the project, case-insensitively", () => {
    expect(check("https://github.com/ACME/Web")).toMatchObject({
      kind: "duplicate",
      input: { externalId: "acme/web" },
    });
  });

  it("only collides within the same source type", () => {
    const same = [{ type: "github_repo", externalId: "1AbCdEfGhIjK", alias: "x" }];
    expect(checkSource({ link: "1AbCdEfGhIjK", alias: "drive" }, same).kind).toBe("ok");
  });

  it.each(["", "a--b", "-a", "a b!", "x".repeat(41)])("rejects alias %j", (alias) => {
    expect(check("acme/api", alias).kind).toBe("bad_alias");
  });

  it("rejects a link that is neither a repo nor a Drive folder", () => {
    expect(check("not a link").kind).toBe("invalid");
  });

  it("rejects an alias another source in the project uses", () => {
    expect(check("acme/api", "WEB")).toEqual({ kind: "alias_taken", alias: "web" });
  });
});

describe("groupSources", () => {
  it("groups by provider in page order, keeping order within a group", () => {
    const groups = groupSources([
      { type: "discord_channel", alias: "chat" },
      { type: "github_repo", alias: "web" },
      { type: "google_drive_folder", alias: "docs" },
      { type: "github_repo", alias: "api" },
    ]);
    expect(groups.map((g) => [g.provider, g.sources.map((s) => s.alias)])).toEqual([
      ["github", ["web", "api"]],
      ["google_drive", ["docs"]],
      ["discord", ["chat"]],
    ]);
  });

  it("puts a type it doesn't know under other, last", () => {
    const groups = groupSources([
      { type: "notion_page", alias: "wiki" },
      { type: "toString", alias: "odd" },
      { type: "email_address", alias: "inbox" },
    ]);
    expect(groups.map((g) => [g.provider, g.sources.length])).toEqual([
      ["email", 1],
      ["other", 2],
    ]);
  });

  it("returns no groups for no sources", () => {
    expect(groupSources([])).toEqual([]);
  });
});

describe("confirmPhrase", () => {
  it.each([
    [{ type: "github_repo", alias: "web" }, "remove github"],
    [{ type: "google_drive_folder", alias: "docs" }, "remove drive"],
    [{ type: "discord_channel", alias: "chat" }, "remove chat"],
  ])("%j", (s, phrase) => {
    expect(confirmPhrase(s)).toBe(phrase);
  });
});

describe("removalNote", () => {
  it("says what a removed source stops doing", () => {
    expect(removalNote({ type: "github_repo", isDefaultResponse: false })).toBe(
      "Workers will no longer see it.",
    );
    expect(removalNote({ type: "discord_channel", isDefaultResponse: true })).toBe(
      "Workers will no longer see it, and its messages will stop reaching this project." +
        " It is the reply channel, so the project will have none until you link another.",
    );
  });
});

describe("sourceUrl", () => {
  it.each([
    [{ type: "github_repo", externalId: "a/b" }, "https://github.com/a/b"],
    [
      { type: "google_drive_folder", externalId: "xyz" },
      "https://drive.google.com/drive/folders/xyz",
    ],
    [{ type: "discord_channel", externalId: "1" }, null],
  ])("%j", (s, url) => {
    expect(sourceUrl(s)).toBe(url);
  });
});

describe("relativeTime", () => {
  const now = new Date("2026-11-05T12:00:00Z");
  it.each([
    ["2026-11-05T11:59:30Z", "just now"],
    ["2026-11-05T11:55:00Z", "5m ago"],
    ["2026-11-05T09:00:00Z", "3h ago"],
    ["2026-11-03T12:00:00Z", "2d ago"],
  ])("%s → %s", (iso, expected) => {
    expect(relativeTime(iso, now)).toBe(expected);
  });
});

describe("workers", () => {
  const T = "2026-11-04T00:00:00.000Z";
  const w = (
    id: string,
    over: { registered?: boolean; ownerId?: string; name?: string; online?: boolean } = {},
  ) => ({
    id,
    workerType: "local" as const,
    ownerChannelType: over.ownerId ? ("discord" as const) : null,
    ownerId: over.ownerId ?? null,
    registered: over.registered ?? true,
    name: over.name ?? null,
    currentTicketId: null,
    lastSeenAt: T,
    createdAt: T,
    status: over.online === false ? ("offline" as const) : ("online" as const),
  });

  it("tells shared, personal and sandbox workers apart, and names them", () => {
    expect(workerGroup(w("shared-1"))).toBe("shared");
    expect(workerGroup(w("local-1", { ownerId: "u1" }))).toBe("personal");
    expect(workerGroup(w("daytona-t1", { registered: false }))).toBe("sandbox");
    expect(workerName(w("shared-1", { name: "build-box" }))).toBe("build-box");
    expect(workerName(w("shared-1"))).toBe("shared-1");
  });

  it("reads a worker's last heartbeat, or never before its first", () => {
    const now = new Date("2026-11-04T00:05:00.000Z");
    expect(lastSeen({ lastSeenAt: T }, now)).toBe("5m ago");
    expect(lastSeen({ lastSeenAt: new Date(0).toISOString() }, now)).toBe("never");
  });

  it("groups online first then by name, and keeps only online sandbox sessions", () => {
    const groups = groupWorkers([
      w("shared-b", { name: "b" }),
      w("shared-z", { name: "a", online: false }),
      w("shared-a", { name: "c" }),
      w("local-1", { ownerId: "u1" }),
      w("daytona-1", { registered: false }),
      w("daytona-2", { registered: false, online: false }),
    ]);
    expect(groups.shared.map((x) => x.id)).toEqual(["shared-b", "shared-a", "shared-z"]);
    expect(groups.personal.map((x) => x.id)).toEqual(["local-1"]);
    expect(groups.sandbox.map((x) => x.id)).toEqual(["daytona-1"]);
  });

  it("offers registered devices other than the ticket's worker as assign targets", () => {
    const targets = assignTargets(
      [
        w("local-1", { ownerId: "u1" }),
        w("shared-a", { name: "a", online: false }),
        w("shared-b", { name: "b" }),
        w("daytona-1", { registered: false }),
      ],
      "shared-b",
    );
    expect(targets.map((x) => x.id)).toEqual(["shared-a", "local-1"]);
  });
});

describe("fileSends", () => {
  const ref = { id: "a1", filename: "x.png", contentType: "image/png", size: 1 };

  it("counts the created and follow_up events that carry files", () => {
    expect(fileSends([{ payload: null }, { payload: { attachments: [ref] } }])).toBe(1);
    expect(
      fileSends([{ payload: { attachments: [ref] } }, { payload: { attachments: [ref, ref] } }]),
    ).toBe(2);
  });

  it("is 0 for text-only tickets and malformed payloads", () => {
    expect(fileSends([])).toBe(0);
    expect(
      fileSends([
        { payload: null },
        { payload: "text" },
        { payload: { sender: { id: "u1" } } },
        { payload: { attachments: [] } },
        { payload: { attachments: "no" } },
      ]),
    ).toBe(0);
  });
});

describe("isShownInline", () => {
  it("draws plain raster pictures only", () => {
    for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]) {
      expect(isShownInline(type)).toBe(true);
    }
    for (const type of ["image/svg+xml", "video/mp4", "application/pdf", "image/png2", null]) {
      expect(isShownInline(type)).toBe(false);
    }
  });
});

describe("formatBytes", () => {
  it("scales to the largest unit under 1024", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(20 * 1024)).toBe("20 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5 MB");
    expect(formatBytes(3.25 * 1024 ** 3)).toBe("3.3 GB");
    expect(formatBytes(2048 * 1024 ** 3)).toBe("2048 GB");
  });

  it("formats any byte count as a number and a known unit", () => {
    fc.assert(
      fc.property(fc.nat({ max: Number.MAX_SAFE_INTEGER }), (bytes) => {
        expect(formatBytes(bytes)).toMatch(/^\d+(\.\d)? (B|KB|MB|GB)$/);
      }),
    );
  });

  it("shows byte counts under 1 KB exactly", () => {
    fc.assert(
      fc.property(fc.nat({ max: 1023 }), (bytes) => {
        expect(formatBytes(bytes)).toBe(`${bytes} B`);
      }),
    );
  });
});

describe("normalizeAlias", () => {
  it("returns a valid alias that normalizing again leaves unchanged", () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const once = normalizeAlias(raw);
        if (once === null) return;
        expect(once.length).toBeLessThanOrEqual(40);
        expect(normalizeAlias(once)).toBe(once);
      }),
    );
  });

  it("accepts any lowercase word joined by single dashes", () => {
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[a-z0-9]{1,5}$/), { minLength: 1, maxLength: 6 }),
        (parts) => {
          const alias = parts.join("-");
          expect(normalizeAlias(alias)).toBe(alias);
        },
      ),
    );
  });
});

describe("run helpers", () => {
  const now = new Date("2026-11-04T01:00:00.000Z");
  it("says how long a run took, or has been going", () => {
    const at = (iso: string) => ({ startedAt: "2026-11-04T00:00:00.000Z", endedAt: iso });
    expect(runDuration(at("2026-11-04T00:00:42.000Z"), now)).toBe("42s");
    expect(runDuration(at("2026-11-04T00:02:05.000Z"), now)).toBe("2m 5s");
    expect(runDuration(at("2026-11-04T01:30:00.000Z"), now)).toBe("1h 30m");
    expect(runDuration({ startedAt: "2026-11-04T00:59:00.000Z", endedAt: null }, now)).toBe(
      "1m 0s",
    );
  });

  const events = [
    { at: "t", type: "message", text: "Reading the login page" },
    { at: "t", type: "tool_call", tool: "Bash", text: "ls -la" },
    { at: "t", type: "tool_result", tool: "Bash", text: "total 0" },
  ] as const;
  it("filters by search (text and tool) and by hidden types", () => {
    expect(filterRunEvents(events, { search: "", hidden: new Set() })).toHaveLength(3);
    expect(filterRunEvents(events, { search: "LOGIN", hidden: new Set() })).toHaveLength(1);
    expect(
      filterRunEvents(events, { search: "bash", hidden: new Set(["tool_result"]) }),
    ).toHaveLength(1);
  });

  it("exports one JSON event per line", () => {
    expect(runToJsonl(events).trim().split("\n")).toHaveLength(3);
  });

  describe("readNewChunks", () => {
    const run = {
      id: "r1",
      ticketId: "t1",
      workerId: "w1",
      agent: "claude",
      model: null,
      status: "running",
      exitCode: null,
      startedAt: "t",
      endedAt: null,
      eventCount: 0,
      errorCount: 0,
      bytes: 0,
      nextSeq: 0,
      truncated: false,
      expired: false,
    } as const;
    const line = (seq: number, i: number) =>
      ({ at: "t", type: "output", text: `${seq}.${i}` }) as const;
    /** A Coordinator holding `chunks`; `ignoresFrom` answers like one from before `from`. */
    const server = (
      chunks: ReadonlyArray<ReadonlyArray<ReturnType<typeof line>>>,
      options: { expired?: boolean; ignoresFrom?: boolean } = {},
    ) => {
      const asked: number[] = [];
      const read = async (from: number) => {
        asked.push(from);
        const start = options.ignoresFrom || options.expired ? 0 : from;
        return {
          run: { ...run, nextSeq: chunks.length, expired: options.expired ?? false },
          ...(options.ignoresFrom ? {} : { fromSeq: from }),
          events: options.expired ? [] : chunks.slice(start).flat(),
        };
      };
      return { read, asked };
    };

    it("ends with the whole transcript however the chunks arrive between reads", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.array(fc.nat(3), { maxLength: 4 }), { maxLength: 6 }),
          async (polls) => {
            const chunks: Array<Array<ReturnType<typeof line>>> = [];
            let held;
            for (const sizes of polls) {
              for (const size of sizes)
                chunks.push(Array.from({ length: size }, (_, i) => line(chunks.length, i)));
              held = await readNewChunks(held, server(chunks).read);
            }
            const full = await server(chunks).read(0);
            expect(held?.events ?? full.events).toEqual(full.events);
          },
        ),
      );
    });

    it("asks only for chunks it lacks, and starts over once the run expired", async () => {
      const chunks = [[line(0, 0)], [line(1, 0)]];
      const first = await readNewChunks(undefined, server(chunks.slice(0, 1)).read);
      const live = server(chunks);
      const second = await readNewChunks(first, live.read);
      expect(live.asked).toEqual([1]);
      expect(second.events.map((e) => e.text)).toEqual(["0.0", "1.0"]);

      const gone = await readNewChunks(second, server(chunks, { expired: true }).read);
      expect(gone.events).toEqual([]);
      const old = server(chunks, { ignoresFrom: true });
      expect((await readNewChunks(first, old.read)).events.map((e) => e.text)).toEqual([
        "0.0",
        "1.0",
      ]);
    });
  });
});

describe("knowledge base helpers", () => {
  it("turns [[slug]] into links the page view opens, and reads them back", () => {
    expect(wikiLinksToMarkdown("See [[billing-rules]] and [[Bad Slug]].")).toBe(
      "See [billing-rules](#kb/billing-rules) and [[Bad Slug]].",
    );
    expect(wikiLinkTarget("#kb/billing-rules")).toBe("billing-rules");
    expect(wikiLinkTarget("https://example.com")).toBeNull();
    expect(wikiLinkTarget(undefined)).toBeNull();
  });

  it("makes slugs from page names", () => {
    expect(toSlug("  Export Pipeline!  ")).toBe("export-pipeline");
    expect(toSlug("***")).toBe("");
  });

  it("diffs lines, with a new page as all additions", () => {
    expect(diffLines("a\nb\nc", "a\nB\nc\nd")).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "add", text: "B" },
      { kind: "same", text: "c" },
      { kind: "add", text: "d" },
    ]);
    expect(diffLines(null, "x")).toEqual([{ kind: "add", text: "x" }]);
    expect(diffLines("x\ny", "x")).toEqual([
      { kind: "same", text: "x" },
      { kind: "del", text: "y" },
    ]);
  });

  it("labels every change status", () => {
    expect(CHANGE_STATUS.proposed.label).toBe("Proposed");
    expect(Object.keys(CHANGE_STATUS)).toHaveLength(5);
  });
});

describe("kbActorLabel", () => {
  it("names the Coordinator, a Worker, or an admin", () => {
    expect(kbActorLabel("llm")).toBe("Coordinator");
    expect(kbActorLabel("worker:shared-1")).toBe("Worker shared-1");
    expect(kbActorLabel("u_123")).toBe("Admin");
  });
});
