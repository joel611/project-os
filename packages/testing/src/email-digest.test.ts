import {
  assignEmail,
  DEFAULT_EMAIL_DIGEST,
  EMAIL_DIGEST_AUTHOR,
  EmailClassifier,
  EmailNotFound,
  EmailRepository,
  listMyEmail,
  openMyEmail,
  KeyValueStore,
  getMyEmail,
  listEmailLabels,
  MemoryRepository,
  type MailMessage,
  type Project,
  ProjectRepository,
  setMailboxEnabled,
  syncMailboxes,
  AuditLogRepository,
} from "@project-os/core";
import type { Requester } from "@project-os/contracts";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { makeTestLayer } from "./index.ts";

const NOW = new Date("2026-11-24T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const ada: Requester = { channelType: "discord", id: "u1" };
const bob: Requester = { channelType: "discord", id: "u2" };

const project = (over: Partial<Project> = {}): Project => ({
  id: "p1",
  orgId: "o1",
  name: "Acme",
  slug: null,
  customInstructions: "Web shop",
  defaultResponseChannelId: null,
  channelDigest: true,
  channelDigestNotify: false,
  knowledgeMaintain: false,
  status: "active",
  createdBy: null,
  createdAt: ago(1000),
  updatedAt: ago(1000),
  ...over,
});

const mail = (
  over: Partial<MailMessage> & { readonly labels?: ReadonlyArray<string> } = {},
): MailMessage & { readonly labels?: ReadonlyArray<string> } => ({
  messageId: "g1",
  threadId: "t1",
  fromName: "Dana",
  fromAddress: "dana@acme.test",
  subject: "Acme launch date",
  body: "We decided the Acme launch is 1 December. Card 4242 4242 4242 4242.",
  receivedAt: ago(5),
  ...over,
});

const setup = (options: Parameters<typeof makeTestLayer>[0] = {}) => {
  const t = makeTestLayer({ now: NOW, ...options });
  const run = <A, E>(effect: Effect.Effect<A, E, any>) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const projects = yield* ProjectRepository;
        yield* projects.insert(project());
        yield* projects.insert(project({ id: "p2", name: "Globex" }));
        return yield* effect;
      }).pipe(Effect.provide(t.layer)) as Effect.Effect<A, E, never>,
    );
  return { ...t, run };
};

describe("syncMailboxes", () => {
  it("reads nothing on the first run, then files a sure match into memory with a redacted quote", async () => {
    const t = setup();
    const out = await t.run(
      Effect.gen(function* () {
        yield* setMailboxEnabled(ada, true, "all");
        t.emailSource.deliver(ada, mail());
        const first = yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        const second = yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        return {
          first,
          second,
          memory: yield* (yield* MemoryRepository).list("p1"),
          stored: yield* (yield* EmailRepository).filed(ada, ["g1"]),
          audit: (yield* (yield* AuditLogRepository).list({ limit: 10 })).entries,
        };
      }),
    );
    expect(out.first).toEqual({ mailboxes: 1, emails: 0 });
    expect(out.second).toEqual({ mailboxes: 1, emails: 1 });
    expect(out.memory).toHaveLength(1);
    expect(out.memory[0]).toMatchObject({ type: "decision", createdBy: EMAIL_DIGEST_AUTHOR });
    const source = out.memory[0]!.sourceMetadata as { quote: string; assignedBy: string };
    expect(source.assignedBy).toBe("classifier");
    expect(source.quote).toContain("[redacted card]");
    expect(source.quote).not.toContain("4242");
    // Stored once filed, and without its body.
    expect(out.stored).toMatchObject([{ status: "assigned", projectId: "p1", body: "" }]);
    expect(out.audit[0]).toMatchObject({
      kind: "digest_event",
      action: "email_filed",
      projectId: "p1",
    });
    // The model saw the redacted text, never the card number.
    expect(JSON.stringify(t.digestCalls)).not.toContain("4242");
  });

  it("stores nothing for an email below the threshold, which stays in Gmail until the person assigns it", async () => {
    const t = setup({ emailConfidence: 0.6 });
    const out = await t.run(
      Effect.gen(function* () {
        const repo = yield* EmailRepository;
        yield* setMailboxEnabled(ada, true, "all");
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        t.emailSource.deliver(ada, mail());
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        const storedBefore = yield* repo.filed(ada, ["g1"]);
        const memoryBefore = yield* (yield* MemoryRepository).list("p1");
        const listedBefore = yield* listMyEmail(ada, null);
        const assigned = yield* assignEmail(ada, "g1", "p1");
        return {
          storedBefore,
          memoryBefore,
          listedBefore,
          assigned,
          listedAfter: yield* listMyEmail(ada, null),
          opened: yield* openMyEmail(ada, "g1"),
          stored: yield* repo.filed(ada, ["g1"]),
          memory: yield* (yield* MemoryRepository).list("p1"),
        };
      }),
    );
    expect(out.storedBefore).toEqual([]);
    expect(out.memoryBefore).toEqual([]);
    expect(out.listedBefore.messages[0]).toMatchObject({ messageId: "g1", projectId: null });
    expect(out.assigned).toEqual({ saved: 1 });
    expect(out.listedAfter.messages[0]).toMatchObject({ messageId: "g1", projectId: "p1" });
    expect(out.opened).toMatchObject({ messageId: "g1", projectId: "p1" });
    expect(out.stored).toMatchObject([{ assignedBy: "person", body: "", confidence: null }]);
    expect(out.memory[0]!.sourceMetadata).toMatchObject({ assignedBy: "person" });
  });

  it("learns from a hand assignment: the next email from that sender goes to the same project", async () => {
    const t = setup();
    const out = await t.run(
      Effect.gen(function* () {
        yield* setMailboxEnabled(ada, true, "all");
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        // Matches no project name: the classifier is unsure.
        t.emailSource.deliver(
          ada,
          mail({ messageId: "g1", subject: "Hello", body: "We decided on a new vendor." }),
        );
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        yield* assignEmail(ada, "g1", "p2");
        t.emailSource.deliver(
          ada,
          mail({ messageId: "g2", subject: "Re: Hello", body: "We decided to sign today." }),
        );
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        return yield* (yield* MemoryRepository).list("p2");
      }),
    );
    expect(out).toHaveLength(2);
    const last = t.emailClassifyCalls.at(-1)!;
    expect(last.projects.find((p) => p.id === "p2")!.examples).toEqual([
      { from: "dana@acme.test", subject: "Hello" },
    ]);
  });

  it("stores nothing when the classifier or the digest fails, and ignores repeats", async () => {
    const classifierDown = setup({ failEmailClassify: "model down" });
    const a = await classifierDown.run(
      Effect.gen(function* () {
        yield* setMailboxEnabled(ada, true, "all");
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        classifierDown.emailSource.deliver(ada, mail(), mail());
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        return yield* (yield* EmailRepository).filed(ada, ["g1"]);
      }),
    );
    expect(a).toEqual([]);

    const digestDown = setup({ failDigest: "boom" });
    const b = await digestDown.run(
      Effect.gen(function* () {
        yield* setMailboxEnabled(ada, true, "all");
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        digestDown.emailSource.deliver(ada, mail());
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        const retry = yield* Effect.flip(assignEmail(ada, "g1", "p1"));
        return { retry, stored: yield* (yield* EmailRepository).filed(ada, ["g1"]) };
      }),
    );
    expect(b.stored).toEqual([]);
    expect(b.retry._tag).toBe("EmailDigestFailed");
  });

  it("reads mail already filed by hand only once", async () => {
    const t = setup();
    const out = await t.run(
      Effect.gen(function* () {
        yield* setMailboxEnabled(ada, true, "all");
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        t.emailSource.deliver(ada, mail({ subject: "Hello", body: "We decided on a new vendor." }));
        yield* assignEmail(ada, "g1", "p2");
        const run = yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        return { run, memory: yield* (yield* MemoryRepository).list("p2") };
      }),
    );
    expect(out.run).toEqual({ mailboxes: 1, emails: 0 });
    expect(out.memory).toHaveLength(1);
  });

  it("does nothing with no projects, and skips a mailbox mid-run or switched off", async () => {
    const t = makeTestLayer({ now: NOW });
    const out = await Effect.runPromise(
      Effect.gen(function* () {
        yield* setMailboxEnabled(ada, true, "all");
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        t.emailSource.deliver(ada, mail());
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        yield* setMailboxEnabled(ada, false);
        const off = yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        return { calls: t.emailClassifyCalls.length, off };
      }).pipe(Effect.provide(t.layer)),
    );
    expect(out).toEqual({ calls: 0, off: { mailboxes: 0, emails: 0 } });
  });

  it("flags a mailbox that needs relinking and stops reading it until it is switched on again", async () => {
    const t = setup();
    const out = await t.run(
      Effect.gen(function* () {
        yield* setMailboxEnabled(ada, true, "all");
        t.emailSource.fail({ message: "no gmail scope", reconnect: true });
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        const flagged = yield* getMyEmail(ada, true);
        t.emailSource.fail({ message: "should not be called", reconnect: false });
        const skipped = yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        t.emailSource.fail(undefined);
        yield* setMailboxEnabled(ada, true, "all");
        const retried = yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        return { flagged, skipped, retried, after: yield* getMyEmail(ada, true) };
      }),
    );
    expect(out.flagged.needsReconnect).toBe(true);
    expect(out.skipped).toEqual({ mailboxes: 0, emails: 0 });
    expect(out.retried.mailboxes).toBe(1);
    expect(out.after).toMatchObject({ needsReconnect: false, enabled: true });
    expect(out.after.lastSyncAt).not.toBeNull();
  });

  it("logs a failed read without flagging when the mailbox is just unavailable", async () => {
    const t = setup();
    const out = await t.run(
      Effect.gen(function* () {
        yield* setMailboxEnabled(ada, true, "all");
        t.emailSource.fail({ message: "gmail 503", reconnect: false });
        const run = yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        return { run, mine: yield* getMyEmail(ada, true) };
      }),
    );
    expect(out.run).toEqual({ mailboxes: 1, emails: 0 });
    expect(out.mine.needsReconnect).toBe(false);
  });

  it("drops old filed emails after a year, and any old waiting ones left from before", async () => {
    const t = setup();
    const out = await t.run(
      Effect.gen(function* () {
        const repo = yield* EmailRepository;
        const row = (messageId: string, status: "assigned" | "unassigned", days: number) => ({
          id: messageId,
          owner: ada,
          messageId,
          threadId: "t",
          fromName: null,
          fromAddress: "a@b.test",
          subject: "s",
          body: "",
          receivedAt: ago(days * 24 * 60),
          status,
          projectId: null,
          assignedBy: null,
          suggestedProjectId: null,
          confidence: null,
        });
        yield* repo.insert(row("old-filed", "assigned", 400));
        yield* repo.insert(row("new-filed", "assigned", 40));
        yield* repo.insert(row("old-waiting", "unassigned", 40));
        yield* repo.insert(row("new-waiting", "unassigned", 1));
        yield* setMailboxEnabled(ada, true, "all");
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        return yield* repo.filed(ada, ["old-filed", "new-filed", "old-waiting", "new-waiting"]);
      }),
    );
    expect(out.map((e) => e.messageId)).toEqual(["new-filed"]);
    // The unassigned rows are gone too (40 days old) or never shown (new): `removeOlder` counted them.
  });
});

describe("syncMailboxes edge cases", () => {
  it("reads an email with no sender name, and skips a mailbox another run is reading", async () => {
    const t = setup();
    const out = await t.run(
      Effect.gen(function* () {
        yield* setMailboxEnabled(ada, true, "all");
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        t.emailSource.deliver(ada, mail({ fromName: null }));
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        const memory = yield* (yield* MemoryRepository).list("p1");
        // Another run holds the mailbox: this one leaves it alone.
        yield* (yield* KeyValueStore).set("email:lock:discord:u1", "1");
        t.emailSource.deliver(ada, mail({ messageId: "g2" }));
        const skipped = yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        return { memory, skipped };
      }),
    );
    expect(out.memory[0]!.sourceMetadata).toMatchObject({ from: "dana@acme.test" });
    expect(out.skipped).toEqual({ mailboxes: 0, emails: 0 });
  });
});

describe("long emails", () => {
  it("cuts a long subject and quotes only the start of the body", async () => {
    const t = setup({ emailConfidence: 0.5 });
    const out = await t.run(
      Effect.gen(function* () {
        yield* setMailboxEnabled(ada, true, "all");
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        t.emailSource.deliver(
          ada,
          mail({ subject: "s".repeat(400), body: `We decided on Acme. ${"x".repeat(900)}` }),
        );
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        yield* assignEmail(ada, "g1", "p1");
        return {
          stored: (yield* (yield* EmailRepository).filed(ada, ["g1"]))[0]!,
          memory: yield* (yield* MemoryRepository).list("p1"),
        };
      }),
    );
    expect(out.stored.subject).toHaveLength(300);
    expect((out.memory[0]!.sourceMetadata as { quote: string }).quote).toHaveLength(500);
  });
});

describe("a classifier that names a project that is gone", () => {
  it("stores nothing", async () => {
    const t = setup();
    const ghost = Layer.succeed(EmailClassifier, {
      classify: () => Effect.succeed({ projectId: "ghost", confidence: 0.99 }),
    });
    const out = await t.run(
      Effect.gen(function* () {
        yield* setMailboxEnabled(ada, true, "all");
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        t.emailSource.deliver(ada, mail());
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        return yield* (yield* EmailRepository).filed(ada, ["g1"]);
      }).pipe(Effect.provide(ghost)),
    );
    expect(out).toEqual([]);
  });
});

describe("assignEmail", () => {
  it("refuses mail that is not in the person's Gmail, a missing project, and mail already filed", async () => {
    const t = setup({ emailConfidence: 0.5 });
    const out = await t.run(
      Effect.gen(function* () {
        t.emailSource.deliver(ada, mail());
        const theirs = yield* Effect.flip(assignEmail(bob, "g1", "p1"));
        const missing = yield* Effect.flip(assignEmail(ada, "nope", "p1"));
        const noProject = yield* Effect.flip(assignEmail(ada, "g1", "ghost"));
        const filed = yield* assignEmail(ada, "g1", "p1");
        const again = yield* Effect.flip(assignEmail(ada, "g1", "p2"));
        return { theirs, missing, noProject, filed, again };
      }),
    );
    expect(out.theirs).toBeInstanceOf(EmailNotFound);
    expect(out.missing).toBeInstanceOf(EmailNotFound);
    expect(out.noProject._tag).toBe("ProjectNotFound");
    expect(out.filed).toEqual({ saved: 1 });
    expect(out.again._tag).toBe("EmailAlreadyFiled");
  });
});

describe("the live Gmail view", () => {
  it("pages through the person's own mail, newest first, and marks what is filed", async () => {
    const t = setup();
    const out = await t.run(
      Effect.gen(function* () {
        t.emailSource.deliver(
          ada,
          ...Array.from({ length: 30 }, (_, i) =>
            mail({ messageId: `g${i}`, receivedAt: ago(100 - i), subject: `Mail ${i}` }),
          ),
        );
        t.emailSource.deliver(bob, mail({ messageId: "bobs" }));
        yield* assignEmail(ada, "g29", "p1");
        const first = yield* listMyEmail(ada, null);
        const second = yield* listMyEmail(ada, first.next);
        return { first, second, bobs: yield* listMyEmail(bob, null) };
      }),
    );
    expect(out.first.messages).toHaveLength(25);
    expect(out.first.messages[0]).toMatchObject({ messageId: "g29", projectId: "p1" });
    expect(out.first.messages[1]!.projectId).toBeNull();
    expect(out.first.next).toBe("25");
    expect(out.second.messages).toHaveLength(5);
    expect(out.second.next).toBeNull();
    expect(out.bobs.messages.map((m) => m.messageId)).toEqual(["bobs"]);
  });

  it("shows the label the person digests, else the whole inbox", async () => {
    const t = setup();
    const out = await t.run(
      Effect.gen(function* () {
        t.emailSource.deliver(
          ada,
          mail({ messageId: "in", labels: ["INBOX", "Label_1"] }),
          mail({ messageId: "out", labels: ["INBOX"] }),
        );
        const everything = yield* listMyEmail(ada, null);
        yield* setMailboxEnabled(ada, true, "Label_1");
        return { everything, labelled: yield* listMyEmail(ada, null) };
      }),
    );
    expect(out.everything.messages).toHaveLength(2);
    expect(out.labelled.messages.map((m) => m.messageId)).toEqual(["in"]);
  });

  it("opens one email, and says so when Gmail no longer has it or is down", async () => {
    const t = setup();
    const out = await t.run(
      Effect.gen(function* () {
        t.emailSource.deliver(ada, mail());
        const opened = yield* openMyEmail(ada, "g1");
        const missing = yield* Effect.flip(openMyEmail(ada, "nope"));
        t.emailSource.fail({ message: "gmail down", reconnect: false });
        const listFails = yield* Effect.flip(listMyEmail(ada, null));
        const getFails = yield* Effect.flip(openMyEmail(ada, "g1"));
        return { opened, missing, listFails, getFails };
      }),
    );
    expect(out.opened).toMatchObject({
      messageId: "g1",
      subject: "Acme launch date",
      projectId: null,
    });
    expect(out.opened.body).toContain("4242");
    expect(out.missing).toBeInstanceOf(EmailNotFound);
    expect(out.listFails.message).toBe("gmail down");
    expect(out.getFails.message).toBe("gmail down");
  });
});

describe("the label a mailbox reads", () => {
  it("needs a label to switch on, reuses it when switched back on, and can change it", async () => {
    const t = setup();
    const out = await t.run(
      Effect.gen(function* () {
        const refused = yield* Effect.flip(setMailboxEnabled(ada, true));
        const off = yield* getMyEmail(ada, true);
        yield* setMailboxEnabled(ada, true, "Label_1");
        const on = yield* getMyEmail(ada, true);
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        // Turned off and on again without saying: the label it had.
        yield* setMailboxEnabled(ada, false);
        yield* setMailboxEnabled(ada, true);
        const again = yield* getMyEmail(ada, true);
        // Changing it while on keeps the cursor: nothing is read twice or skipped.
        const repo = yield* EmailRepository;
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        const before = yield* repo.mailbox(ada);
        yield* setMailboxEnabled(ada, true, "all");
        const after = yield* repo.mailbox(ada);
        return {
          refused,
          off,
          on,
          again,
          kept: after!.cursor !== null && after!.cursor === before!.cursor,
          label: after!.label,
        };
      }),
    );
    expect(out.refused._tag).toBe("EmailLabelRequired");
    expect(out.off).toMatchObject({ enabled: false, label: null });
    expect(out.on).toMatchObject({ enabled: true, label: "Label_1" });
    expect(out.again).toMatchObject({ enabled: true, label: "Label_1" });
    expect(out.kept).toBe(true);
    expect(out.label).toBe("all");
  });

  it("reads only mail with the chosen label, and nothing for a mailbox with no label yet", async () => {
    const t = setup();
    const out = await t.run(
      Effect.gen(function* () {
        const repo = yield* EmailRepository;
        // A mailbox switched on before labels existed: on, but no label.
        yield* repo.saveMailbox({
          owner: ada,
          enabled: true,
          createTasks: false,
          label: null,
          cursor: "old",
          lastSyncAt: null,
          needsReconnect: false,
        });
        const skipped = yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        // Choosing a label starts from now, not from the old cursor.
        yield* setMailboxEnabled(ada, true, "Label_1");
        const restarted = (yield* repo.mailbox(ada))!.cursor;
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        t.emailSource.deliver(
          ada,
          mail({ messageId: "in", labels: ["INBOX", "Label_1"] }),
          mail({ messageId: "out", labels: ["INBOX"] }),
        );
        yield* syncMailboxes(DEFAULT_EMAIL_DIGEST);
        return {
          skipped,
          restarted,
          syncs: t.emailSource.syncs,
          filed: (yield* (yield* MemoryRepository).list("p1")).length,
        };
      }),
    );
    expect(out.skipped).toEqual({ mailboxes: 0, emails: 0 });
    expect(out.restarted).toBeNull();
    expect(out.syncs.every((s) => s.label === "Label_1")).toBe(true);
    // Only the labelled one was read; the other never left the mailbox.
    expect(out.filed).toBe(1);
  });

  it("lists the labels a person may pick from", async () => {
    const t = setup();
    t.emailSource.setLabels([{ id: "Label_1", name: "Clients" }]);
    const labels = await t.run(listEmailLabels(ada));
    expect(labels).toEqual([{ id: "Label_1", name: "Clients" }]);
    t.emailSource.fail({ message: "down", reconnect: false });
    const failed = await t.run(Effect.flip(listEmailLabels(ada)));
    expect(failed.message).toBe("down");
  });
});

describe("getMyEmail", () => {
  it("shows an off, empty mailbox for someone who never switched it on", async () => {
    const t = setup();
    const mine = await t.run(getMyEmail(bob, false));
    expect(mine).toEqual({
      available: false,
      enabled: false,
      label: null,
      needsReconnect: false,
      lastSyncAt: null,
      createTasks: false,
      projects: [
        { id: "p1", name: "Acme" },
        { id: "p2", name: "Globex" },
      ],
    });
  });
});
