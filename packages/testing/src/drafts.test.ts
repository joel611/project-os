import {
  draftMailto,
  draftOpenUrl,
  draftReplyOnTicket,
  getDraft,
  ProjectRepository,
  ProjectSourceRepository,
  PublicBaseUrl,
  TicketRepository,
  type Project,
  type Ticket,
} from "@project-os/core";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { makeTestLayer } from "./index.ts";

const T0 = "2026-11-04T00:00:00.000Z";

const project: Project = {
  id: "p1",
  orgId: "o1",
  name: "Acme",
  slug: null,
  customInstructions: "",
  defaultResponseChannelId: null,
  channelDigest: true,
  channelDigestNotify: false,
  knowledgeMaintain: false,
  status: "active",
  createdBy: null,
  createdAt: T0,
  updatedAt: T0,
};

const ticket: Ticket = {
  id: "t1",
  projectId: "p1",
  status: "in_progress",
  title: "Deploy",
  intent: null,
  inputSummary: "Deploy",
  priority: null,
  workerType: "local",
  workerId: "w1",
  requester: null,
  result: null,
  error: null,
  createdAt: T0,
  assignedAt: T0,
  startedAt: T0,
  lastActivityAt: T0,
  completedAt: null,
  updatedAt: T0,
};

const setup = (withSource: boolean) =>
  Effect.gen(function* () {
    yield* (yield* ProjectRepository).insert(project);
    yield* (yield* TicketRepository).insert(ticket);
    if (!withSource) return;
    yield* (yield* ProjectSourceRepository).insert({
      id: "s1",
      projectId: "p1",
      type: "discord_channel",
      externalId: "chan-1",
      name: "#general",
      alias: "src-s1",
      description: null,
      direction: "both",
      isDefaultResponse: true,
      config: {},
      status: "active",
      connectedBy: null,
      createdAt: T0,
      updatedAt: T0,
    });
  });

const run = <A, E>(
  eff: Effect.Effect<A, E, any>,
  options: { source?: boolean; base?: string } = {},
) => {
  const t = makeTestLayer();
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* setup(options.source ?? true);
      return yield* eff;
    }).pipe(
      Effect.provide(t.layer),
      options.base === undefined ? (e) => e : Effect.provideService(PublicBaseUrl, options.base),
    ) as Effect.Effect<A, E>,
  ).then((value) => ({ value, sent: t.sent }));
};

const draft = { ticketId: "t1", to: "a@b.co, c@d.co", subject: "Re: Hi", body: "Hello\nthere" };

describe("draftReplyOnTicket", () => {
  it("posts the draft with a link to its page and keeps it to be opened", async () => {
    const { value, sent } = await run(
      Effect.gen(function* () {
        const out = yield* draftReplyOnTicket({ ...draft, cc: "e@f.co" });
        return { out, stored: yield* getDraft(out.draftId) };
      }),
      { base: "https://os.test/" },
    );
    expect(value.out.openUrl).toBe(`https://os.test/drafts/${value.out.draftId}`);
    expect(value.stored).toMatchObject({ to: draft.to, cc: "e@f.co", ticketId: "t1" });
    expect(sent[0]).toMatchObject({
      channelId: "chan-1",
      draft: { to: draft.to, cc: "e@f.co", subject: "Re: Hi", openUrl: value.out.openUrl },
    });
  });

  it("shows the draft without a button when no public URL is set, and cuts a long body", async () => {
    const { value, sent } = await run(draftReplyOnTicket({ ...draft, body: "x".repeat(2000) }));
    expect(value.openUrl).toBeNull();
    expect(sent[0]!.draft).not.toHaveProperty("openUrl");
    expect(sent[0]!.draft!.body).toHaveLength(1201);
    expect(sent[0]!.draft).not.toHaveProperty("cc");
  });

  it("fails when there is nowhere to post it", async () => {
    await expect(run(draftReplyOnTicket(draft), { source: false })).rejects.toMatchObject({
      _tag: "NoPromptChannel",
    });
  });

  it("fails for a draft that doesn't exist", async () => {
    await expect(run(getDraft("nope"))).rejects.toMatchObject({ _tag: "DraftNotFound" });
  });
});

describe("draft links", () => {
  it("builds a mailto link with every part encoded", () => {
    expect(draftMailto({ to: "a@b.co, c@d.co", subject: "A & B", body: "x\ny" })).toBe(
      "mailto:a%40b.co,c%40d.co?subject=A%20%26%20B&body=x%0D%0Ay",
    );
    expect(draftMailto({ to: "a@b.co", cc: "c@d.co", subject: "s", body: "b" })).toContain(
      "cc=c%40d.co&",
    );
  });

  it("has no page link without a public URL", () => {
    expect(draftOpenUrl("", "1")).toBeUndefined();
    expect(draftOpenUrl("https://x.test//", "1")).toBe("https://x.test/drafts/1");
  });
});
