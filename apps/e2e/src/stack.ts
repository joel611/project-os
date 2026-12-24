import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { AuthApi } from "@project-os/auth";
import { GMAIL_READ_SCOPE } from "@project-os/contracts";
import {
  type ChannelDigestConfig,
  Clock,
  DEFAULT_CHANNEL_DIGEST,
  type DigestRun,
  digestChannels,
  type IntentClassifier,
  issueSandboxToken,
  recordSandboxRun,
  type SandboxRun,
  type SkillSource,
  type WorkerLauncher,
} from "@project-os/core";
import { DrizzleBun, ensureOrg, LocalLive } from "@project-os/infra-local";
import {
  AgentRuntimeEcho,
  type ChannelDigestCall,
  makeChannelDigesterRecording,
  makeWikiMaintainerRecording,
  makeEmailClassifierFake,
  makeSidekickRecording,
  type SidekickCall,
} from "@project-os/testing";
import { Effect, Layer } from "effect";
import { forwardCommand } from "../../../packages/channel-discord/src/commands.ts";
import { fakeCommand } from "../../../packages/channel-discord/src/fake.ts";
import type { CoordinatorTarget } from "../../../packages/channel-discord/src/forward.ts";
import type { ActionRow } from "../../../packages/channel-discord/src/prompts.ts";
import type { DiscordEmbed } from "../../../packages/channel-discord/src/draft.ts";
import { createReplyApp, type ReplyTarget } from "../../../packages/channel-discord/src/reply.ts";
import { registerDevice } from "../../watcher/src/register.ts";
import type { Git } from "../../watcher/src/git.ts";
import { sessionLogFiles } from "../../watcher/src/session-log.ts";
import type { SessionIo } from "../../watcher/src/spawn.ts";
import { createWorkspaces, type Workspaces } from "../../watcher/src/workspace.ts";
import { assembleCoordinator, type CoordinatorAdapters } from "../../coordinator/src/assembly.ts";
import { type FakeOAuth, startFakeOAuth } from "./fake-oauth.ts";

// Every component on its own localhost port. The Coordinator is the one the entry files build
// (`assembleCoordinator`), on the local platform with settings from this file's `env`.
// Real: SQLite, Coordinator HTTP + MCP, HTTP channel gateway, Discord adapter /reply.
// Faked: discord.js (a recording `post`), the AI ports, and, with `connections`, Google, GitHub
// and ClickUp (one fake OAuth server), so no test reaches a provider. `fetch` to any
// non-localhost host throws.

/** A file on a fake Discord message, as the adapter reports it. */
/** A message in the fake Gmail mailbox. */
export interface FakeGmailMessage {
  readonly id: string;
  readonly from: string;
  readonly subject: string;
  readonly body: string;
  /** Default `INBOX`. */
  readonly labels?: ReadonlyArray<string>;
}

export interface MessageFile {
  readonly id: string;
  readonly filename: string;
  readonly contentType: string | null;
  readonly size: number;
  readonly url: string;
}

export interface Posted {
  readonly target: ReplyTarget;
  readonly content: string;
  readonly files?: ReadonlyArray<{ readonly filename: string; readonly data: Uint8Array }>;
  /** Whom the Coordinator asked the adapter to notify; absent on every other message. */
  readonly pingUserIds?: ReadonlyArray<string>;
}

export interface CreatedThreadCall {
  readonly channelId: string;
  readonly messageId?: string;
  readonly name: string;
}

export interface ReactionCall {
  readonly channelId: string;
  readonly threadId?: string;
  readonly messageId: string;
  readonly emoji: string;
}

export interface PostedPrompt {
  readonly target: ReplyTarget;
  readonly content: string;
  /** The buttons or select menu, as sent to Discord. */
  readonly components: ActionRow[];
  /** Embeds sent with it (a draft email). */
  readonly embeds?: DiscordEmbed[];
  /** Message id handed back (`discord-prompt-1`, …). */
  readonly messageId: string;
}

export interface Stack {
  /** Coordinator base URL, e.g. `http://localhost:54321`. */
  readonly url: string;
  /** The Coordinator as a Channel Adapter calls it: URL plus the service token. */
  readonly coordinator: CoordinatorTarget;
  /** The seeded operator's dashboard session token, signed in at /api/auth/sign-in/email. */
  readonly operatorToken: string;
  /** Messages the Discord adapter was told to post. */
  readonly posted: Posted[];
  /** Channels the Discord adapter was told to create (ids `discord-new-1`, …). */
  readonly createdChannels: string[];
  /** Channel renames the Discord adapter was asked for; `failRenames` makes them fail. */
  readonly renamedChannels: { channelId: string; name: string }[];
  /** Make channel renames fail with this message (null: succeed again). */
  readonly failRenames: (message: string | null) => void;
  /** Threads the Discord adapter was told to open (ids `discord-thread-1`, …). */
  readonly createdThreads: CreatedThreadCall[];
  /** Reactions the Discord adapter was told to add. */
  readonly reactions: ReactionCall[];
  /** Prompts (messages with buttons) the Discord adapter was told to post. */
  readonly prompts: PostedPrompt[];
  /**
   * Files on the messages fake Discord still holds, by `<channelId>/<messageId>`. Re-reading a
   * message returns its entry (the fresh links); a message with no entry is "deleted".
   */
  readonly messageFiles: Map<string, MessageFile[]>;
  /**
   * Serves `bytes` from a fake CDN on localhost and returns the URL, for an attachment the
   * Coordinator should copy (the stack allows downloads from `localhost` only).
   */
  readonly hostFile: (name: string, bytes: Uint8Array | string, type?: string) => string;
  /** Calls the dashboard API as the signed-in operator; resolves to the JSON body. */
  readonly json: (method: string, path: string, body?: unknown) => Promise<any>;
  /** The admin dialogue's Coordinator actions, run against this stack (real gateway + adapter). */
  readonly admin: ReturnType<typeof assembleCoordinator>["admin"];
  /** Creates a project and links `channelId` as its default response channel. */
  readonly linkChannel: (channelId: string) => Promise<string>;
  /** Turns the faked Sidekick took, with the requester's GitHub token as a tool would see it. */
  readonly sidekickCalls: SidekickCall[];
  /** Calls the Channel Digest made to its (faked) model. */
  readonly digestCalls: ChannelDigestCall[];
  /**
   * One Channel Digest run, as the Cron tick does it. Default settings, except nothing waits
   * for a quiet channel unless `config` says so.
   */
  readonly runDigest: (config?: Partial<ChannelDigestConfig>) => Promise<ReadonlyArray<DigestRun>>;
  /** What the Knowledge Base maintainer was asked. */
  readonly wikiCalls: { readonly ingests: unknown[]; readonly lints: unknown[] };
  /** One run of the `knowledge-base` job, as the Cron tick does. */
  readonly runKnowledge: () => Promise<void>;
  /**
   * The Email Digest, when started with `email`: a fake Gmail API on localhost that the real
   * Gmail reader talks to, and the run the Cron tick makes.
   */
  readonly email?: {
    /** Mail in the fake mailbox; the next sync reads what arrived since the cursor. */
    readonly deliver: (...messages: FakeGmailMessage[]) => void;
    readonly gmailCalls: string[];
    readonly classifyCalls: Array<{ from: string; subject: string; body: string }>;
    readonly runDigest: () => Promise<void>;
  };
  /** The SQLite file every component shares. */
  readonly dbPath: string;
  /** One GitHub merge check, as the scheduler/cron runs it. */
  readonly checkPullRequests: () => Promise<void>;
  /** Moves the Coordinator's `Clock` forward, past waits such as a PR's next check. */
  readonly advanceClock: (ms: number) => void;
  /** The fake Google/GitHub OAuth server, when started with `connections`. */
  readonly oauth?: FakeOAuth;
  /** The stand-in dashboard's origin Google sign-in returns to, when started with `connections`. */
  readonly webUrl?: string;
  /** The Coordinator's Better Auth, for a test to set up a session the UI can't make. */
  readonly auth: AuthApi;
  /** Sets the dashboard role of the user with this email, as an admin would on the Members page. */
  readonly setRole: (email: string, role: "admin" | "member") => Promise<void>;
  /**
   * Connects an MCP client the way Claude Code does (SDK streamable HTTP). `token`: a registered
   * device's secret, as the Watcher puts in Claude Code's MCP config, or a sandbox session's.
   */
  readonly worker: (token: string) => Promise<Client>;
  /**
   * A Watcher's workspaces (their folder is removed on `stop`), checked out with `git`. The
   * default git fails every clone and fetch, since no test may reach GitHub.
   */
  readonly workspaces: (git?: Git) => Workspaces & { readonly root: string };
  /**
   * How a Watcher records its sessions: each session's log goes under `dir` (removed on `stop`),
   * and what it shows goes to `terminal`.
   */
  readonly sessions: (terminal?: SessionIo["terminal"]) => SessionIo & { readonly dir: string };
  /** Mints the MCP token a sandbox session launched as `workerId` would get. */
  readonly sandboxToken: (workerId: string) => Promise<string>;
  /** Keeps a finished sandbox session's output as a run, as the Coordinator's launcher hook does. */
  readonly recordSandboxRun: (session: SandboxRun) => Promise<void>;
  /**
   * Adds a shared worker the way an admin does: `/register-worker shared:True` in the admin
   * channel, the Watcher trading the code at POST /workers/register, then a heartbeat so it
   * reads as online. Returns its id, secret, and an MCP client that sends the secret.
   */
  readonly registerSharedWorker: (
    name?: string,
  ) => Promise<{ readonly workerId: string; readonly secret: string; readonly mcp: Client }>;
  readonly stop: () => Promise<void>;
}

export const ORG_ID = "o1";
/** Admin channel and the one admin allowed to run slash commands there. */
export const ADMIN_CHANNEL = "admin-chan";
export const ADMIN_USER = "admin-1";
/** The seeded dashboard operator (ADMIN_EMAIL / ADMIN_PASSWORD). */
export const OPERATOR = { email: "operator@project-os.test", password: "operator-password" };
/** COORDINATOR_SERVICE_TOKEN: what the Discord adapter calls /inbound and friends with. */
export const SERVICE_TOKEN = "integration-service-token";

const isLocal = (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : input);
  return url.hostname === "localhost" || url.hostname === "127.0.0.1";
};

export const startStack = async (options: {
  readonly classifier: Layer.Layer<IntentClassifier>;
  /**
   * Google and GitHub against a fake OAuth server: account linking, and Google sign-in for a
   * stand-in dashboard (`webUrl`).
   */
  readonly connections?: boolean;
  /**
   * A Discord OAuth client on the fake server (DISCORD_CLIENT_ID): a connect link for a Discord
   * user then completes only in a browser signed in to Discord as them. Needs `connections`.
   */
  readonly discordOAuth?: boolean;
  /** ADMIN_EMAILS: who besides the seeded operator may use the dashboard. */
  readonly allowedEmails?: ReadonlyArray<string>;
  /** MCP_OAUTH: how MCP clients register to sign in with OAuth. Needs `connections`. */
  readonly mcpOAuth?: "cimd" | "dcr";
  /** GOOGLE_ALLOWED_DOMAINS: the only Workspace domains Google sign-in takes. */
  readonly allowedDomains?: ReadonlyArray<string>;
  readonly workerLauncher?: typeof WorkerLauncher.Service;
  /** Where skills come from. Default: GitHub, which this stack's fetch guard refuses. */
  readonly skillSource?: typeof SkillSource.Service;
  readonly githubSkills?: { readonly fetch: typeof fetch; readonly token?: string };
  readonly githubFetch?: typeof fetch;
  /**
   * Tickets one shared device may hold. Default here 100, so suites that open several
   * tickets on one shared worker don't queue them; production defaults to 1.
   */
  readonly sharedWorkerMaxTickets?: number;
  /** Largest file copied into storage. Default: the production limit. */
  readonly maxAttachmentBytes?: number;
  /** Make every Channel Digest model call fail with this message. */
  readonly failDigest?: string;
  /** Every Knowledge Base maintainer call fails with this message. */
  readonly failKnowledge?: string;
  /**
   * Turns the Email Digest on (`EMAIL_DIGEST`): Google linking asks for Gmail read access, mail
   * is read from a fake Gmail API on localhost, and a fake classifier matches project names.
   * Needs `connections`.
   */
  readonly email?: { readonly confidence?: number };
  /** Mounts the credential proxy (`SANDBOX_CREDENTIAL_PROXY`), forwarding to these origins. */
  readonly credentialProxy?: NonNullable<CoordinatorAdapters["providers"]>["egress"];
}): Promise<Stack> => {
  if (options.skillSource && options.githubSkills) {
    throw new Error("skillSource and githubSkills are mutually exclusive");
  }
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    if (!isLocal(input)) throw new Error(`integration stack blocked external fetch: ${input}`);
    return realFetch(input, init);
  }) as typeof fetch;

  const dir = mkdtempSync(join(tmpdir(), "stack-"));
  const dbPath = join(dir, "project-os.sqlite");
  ensureOrg(dbPath, { id: ORG_ID, name: "Org" });

  const posted: Posted[] = [];
  const createdChannels: string[] = [];
  const renamedChannels: { channelId: string; name: string }[] = [];
  const renameControl = { failure: null as string | null };
  const createdThreads: CreatedThreadCall[] = [];
  const reactions: ReactionCall[] = [];
  const prompts: PostedPrompt[] = [];
  const messageFiles = new Map<string, MessageFile[]>();
  const cdnFiles = new Map<string, { bytes: Uint8Array | string; type: string }>();
  const cdn = Bun.serve({
    port: 0,
    fetch: (req) => {
      const file = cdnFiles.get(new URL(req.url).pathname);
      return file
        ? new Response(file.bytes, { headers: { "content-type": file.type } })
        : new Response("gone", { status: 404 });
    },
  });
  const adapter = createReplyApp(
    async (target, content, files, pingUserIds) =>
      void posted.push({
        target,
        content,
        ...(files && { files }),
        ...(pingUserIds && { pingUserIds }),
      }),
    async (name) => {
      createdChannels.push(name);
      // Discord lowercases and hyphenates text channel names.
      return {
        channelId: `discord-new-${createdChannels.length}`,
        name: name.toLowerCase().replace(/\s+/g, "-"),
      };
    },
    async (input) => {
      createdThreads.push(input);
      return { threadId: `discord-thread-${createdThreads.length}` };
    },
    async (input) => void reactions.push(input),
    async (target, message) => {
      const messageId = `discord-prompt-${prompts.length + 1}`;
      prompts.push({ target, ...message, messageId });
      return { messageId };
    },
    async ({ channelId, messageId }) => {
      const files = messageFiles.get(`${channelId}/${messageId}`);
      if (!files) throw new Error("Unknown Message");
      return files;
    },
    async (input) => {
      if (renameControl.failure !== null) throw new Error(renameControl.failure);
      renamedChannels.push(input);
      return input;
    },
  ).listen(0);

  const oauth = options.connections ? startFakeOAuth() : undefined;
  // Stands where the dashboard is served, so Google sign-in has somewhere to return to.
  const web = oauth ? Bun.serve({ port: 0, fetch: () => new Response("dashboard") }) : undefined;

  const gmailMessages: FakeGmailMessage[] = [];
  const gmailCalls: string[] = [];
  const gmail = options.email
    ? Bun.serve({
        port: 0,
        fetch: (req) => {
          const { pathname, search } = new URL(req.url);
          gmailCalls.push(`${pathname}${search} ${req.headers.get("authorization")}`);
          const b64 = (text: string) => btoa(text).replace(/\+/g, "-").replace(/\//g, "_");
          if (pathname.endsWith("/profile")) {
            return Response.json({ historyId: String(gmailMessages.length) });
          }
          if (pathname.endsWith("/history")) {
            const params = new URL(req.url).searchParams;
            const start = Number(params.get("startHistoryId"));
            const labelId = params.get("labelId");
            return Response.json({
              history: gmailMessages
                .slice(start)
                .map((m, i) => ({ m, id: String(start + i + 1) }))
                // Gmail only reports changes to mail that has the label asked for.
                .filter(({ m }) => (m.labels ?? ["INBOX"]).includes(labelId!))
                .map(({ m, id }) => ({ id, messagesAdded: [{ message: { id: m.id } }] })),
              historyId: String(gmailMessages.length),
            });
          }
          if (pathname.endsWith("/labels")) {
            return Response.json({
              labels: [
                { id: "INBOX", name: "INBOX", type: "system" },
                { id: "Label_1", name: "Clients", type: "user" },
              ],
            });
          }
          if (pathname.endsWith("/messages")) {
            const params = new URL(req.url).searchParams;
            const offset = Number(params.get("pageToken") ?? 0);
            const limit = Number(params.get("maxResults"));
            const shown = gmailMessages
              .filter((m) => (m.labels ?? ["INBOX"]).includes(params.get("labelIds")!))
              .toReversed();
            return Response.json({
              messages: shown.slice(offset, offset + limit).map((m) => ({ id: m.id })),
              ...(offset + limit < shown.length && { nextPageToken: String(offset + limit) }),
            });
          }
          const m = gmailMessages.find((x) => pathname.endsWith(`/messages/${x.id}`));
          if (!m) return new Response("", { status: 404 });
          return Response.json({
            id: m.id,
            snippet: m.body.slice(0, 100),
            threadId: `t-${m.id}`,
            labelIds: m.labels ?? ["INBOX"],
            internalDate: String(Date.now()),
            payload: {
              mimeType: "text/plain",
              headers: [
                { name: "From", value: m.from },
                { name: "Subject", value: m.subject },
              ],
              body: { data: b64(m.body) },
            },
          });
        },
      })
    : undefined;
  if (options.email) oauth!.scope = `openid email profile drive.readonly ${GMAIL_READ_SCOPE}`;
  const emailClassifier = makeEmailClassifierFake({
    ...(options.email?.confidence === undefined ? {} : { confidence: options.email.confidence }),
  });
  const sidekick = makeSidekickRecording({ probe: "github" });
  const digester = makeChannelDigesterRecording(
    options.failDigest === undefined ? {} : { fail: options.failDigest },
  );

  const wiki = makeWikiMaintainerRecording(
    options.failKnowledge === undefined ? {} : { fail: options.failKnowledge },
  );

  // Better Auth and the signed links need the Coordinator's URL when it is assembled, so the
  // port is taken first and hands requests to the app built for it.
  let handle: (request: Request) => Response | Promise<Response>;
  const server = Bun.serve({ port: 0, fetch: (request) => handle(request) });
  const url = `http://localhost:${server.port}`;
  const oauthClient = (prefix: string, id: string) => ({
    [`${prefix}_CLIENT_ID`]: `${id}-client`,
    [`${prefix}_CLIENT_SECRET`]: `${id}-secret`,
  });
  let clockSkewMs = 0;

  const coordinator = assembleCoordinator({
    env: {
      COORDINATOR_SERVICE_TOKEN: SERVICE_TOKEN,
      BETTER_AUTH_SECRET: "integration-secret-integration-secret",
      ADMIN_EMAIL: OPERATOR.email,
      ADMIN_PASSWORD: OPERATOR.password,
      ADMIN_EMAILS: options.allowedEmails?.join(","),
      GOOGLE_ALLOWED_DOMAINS: options.allowedDomains?.join(","),
      ADMIN_CHANNEL_ID: ADMIN_CHANNEL,
      ADMIN_USER_IDS: ADMIN_USER,
      SHARED_WORKER_MAX_TICKETS: String(options.sharedWorkerMaxTickets ?? 100),
      WEB_ORIGIN: web?.url.origin,
      MCP_OAUTH: options.mcpOAuth,
      ...(oauth && {
        ...oauthClient("GOOGLE", "g"),
        ...oauthClient("GITHUB", "h"),
        ...oauthClient("CLICKUP", "c"),
      }),
      ...(options.discordOAuth && oauthClient("DISCORD", "d")),
      ...(options.email && { EMAIL_DIGEST: "true" }),
      ...(options.credentialProxy && { SANDBOX_CREDENTIAL_PROXY: "true" }),
      SKILLS_GITHUB_TOKEN: options.githubSkills?.token,
    },
    publicUrl: url,
    orgId: ORG_ID,
    database: DrizzleBun(dbPath),
    platform: ({ skillSource, workerLauncher, assetSecret }) => {
      const launcher = options.workerLauncher ?? workerLauncher;
      return Layer.merge(
        LocalLive({
          dbPath,
          adapterUrls: { discord: `http://localhost:${adapter.server!.port}` },
          ...(launcher && { workerLauncher: launcher }),
          skillSource: options.skillSource ?? skillSource,
          assets: { dir: join(dir, "assets"), publicUrl: url, secret: assetSecret },
        }),
        Layer.succeed(Clock, { now: Effect.sync(() => new Date(Date.now() + clockSkewMs)) }),
      );
    },
    ai: () =>
      Layer.mergeAll(
        options.classifier,
        AgentRuntimeEcho,
        sidekick.layer,
        digester.layer,
        wiki.layer,
        emailClassifier.layer,
      ),
    providers: {
      auth: (settings) => ({
        ...settings,
        ...(settings.google && { google: { ...settings.google, ...oauth!.endpoints("google") } }),
        ...(settings.github && { github: { ...settings.github, ...oauth!.endpoints("github") } }),
        ...(settings.clickup && {
          clickup: { ...settings.clickup, ...oauth!.endpoints("clickup") },
        }),
        ...(settings.discord && {
          discord: { ...settings.discord, ...oauth!.endpoints("discord") },
        }),
      }),
      ...((options.githubFetch ?? options.githubSkills?.fetch) && {
        githubFetch: options.githubFetch ?? options.githubSkills!.fetch,
      }),
      // The real Gmail reader, pointed at the fake API: the only change is the origin.
      ...(gmail && {
        gmailFetch: (input: string, init?: RequestInit) =>
          fetch(
            input.replace("https://gmail.googleapis.com", `http://localhost:${gmail.port}`),
            init,
          ),
      }),
      attachments: {
        hosts: ["localhost"],
        ...(options.maxAttachmentBytes && { maxBytes: options.maxAttachmentBytes }),
      },
      ...(options.credentialProxy && { egress: options.credentialProxy }),
    },
  });
  handle = (request) => coordinator.app.fetch(request);
  const { auth, runtime, admin } = coordinator;
  await auth.ready();
  const signIn = await fetch(`${url}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(OPERATOR),
  });
  const operatorToken = signIn.headers.get("set-auth-token")!;
  const target: CoordinatorTarget = { url, token: SERVICE_TOKEN };

  const clients: Client[] = [];
  const worker = async (token: string) => {
    const client = new Client({ name: "integration-worker", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    clients.push(client);
    return client;
  };

  const json = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${operatorToken}`,
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return res.json() as Promise<any>;
  };

  return {
    url,
    coordinator: target,
    operatorToken,
    setRole: async (email, role) => {
      const ctx = await auth.auth.$context;
      const user = await ctx.internalAdapter.findUserByEmail(email.toLowerCase());
      await ctx.internalAdapter.updateUser(user!.user.id, { role });
    },
    posted,
    createdChannels,
    renamedChannels,
    failRenames: (message) => {
      renameControl.failure = message;
    },
    createdThreads,
    reactions,
    prompts,
    messageFiles,
    hostFile: (name, bytes, type = "application/octet-stream") => {
      const path = `/files/${name}`;
      cdnFiles.set(path, { bytes, type });
      return `http://localhost:${cdn.port}${path}`;
    },
    sidekickCalls: sidekick.calls,
    digestCalls: digester.calls,
    wikiCalls: { ingests: wiki.ingests, lints: wiki.lints },
    runKnowledge: () => coordinator.jobs.find((job) => job.name === "knowledge-base")!.run(),
    runDigest: (config) =>
      runtime.runPromise(digestChannels({ ...DEFAULT_CHANNEL_DIGEST, quietMs: 0, ...config })),
    ...(gmail && {
      email: {
        deliver: (...messages: FakeGmailMessage[]) => void gmailMessages.push(...messages),
        gmailCalls,
        classifyCalls: emailClassifier.calls,
        runDigest: () => coordinator.jobs.find((job) => job.name === "email-digest")!.run(),
      },
    }),
    dbPath,
    checkPullRequests: () => coordinator.jobs.find((job) => job.name === "pull-requests")!.run(),
    advanceClock: (ms) => {
      clockSkewMs += ms;
    },
    ...(oauth && { oauth }),
    ...(web && { webUrl: web.url.origin }),
    auth,
    json,
    admin,
    linkChannel: async (channelId) => {
      const { project } = await json("POST", "/projects", { name: "Acme" });
      await json("POST", `/projects/${project.id}/sources`, {
        type: "discord_channel",
        externalId: channelId,
        name: `#${channelId}`,
        alias: "chat",
        isDefaultResponse: true,
      });
      return project.id as string;
    },
    worker,
    workspaces: (git) => {
      const root = mkdtempSync(join(dir, "workspaces-"));
      const offline: Git = async () => ({
        code: 128,
        stdout: "",
        stderr: "fatal: no network in the integration stack",
      });
      return {
        root,
        ...createWorkspaces({ root, git: git ?? offline, env: { PATH: process.env.PATH } }),
      };
    },
    sessions: (terminal = { out: () => {}, err: () => {} }) => {
      const logs = mkdtempSync(join(dir, "sessions-"));
      return {
        dir: logs,
        newRunId: () => crypto.randomUUID(),
        now: () => new Date(),
        secrets: [],
        terminal,
        openLog: sessionLogFiles(logs),
      };
    },
    recordSandboxRun: (session) => runtime.runPromise(recordSandboxRun(session) as any),
    sandboxToken: (workerId) =>
      runtime.runPromise(issueSandboxToken(workerId, 600) as Effect.Effect<string, never, any>),
    registerSharedWorker: async (name = "shared-box") => {
      const admin = { channelId: ADMIN_CHANNEL, userId: ADMIN_USER, name: "Admin" };
      const command = fakeCommand(admin, "register-worker", { shared: "true" })!;
      const reply = await forwardCommand(target, command, fetch);
      const token = /sh -s -- (\S+)/.exec(reply.content)![1]!;
      const credentials = await registerDevice({ server: url, token, name }, fetch);
      const mcp = await worker(credentials.secret);
      await mcp.callTool({
        name: "worker_heartbeat",
        arguments: { workerId: credentials.workerId, workerType: "local" },
      });
      return { workerId: credentials.workerId, secret: credentials.secret, mcp };
    },
    stop: async () => {
      await Promise.all(clients.map((c) => c.close()));
      await server.stop();
      await adapter.stop();
      oauth?.stop();
      await cdn.stop(true);
      await gmail?.stop(true);
      await web?.stop(true);
      await coordinator.dispose();
      globalThis.fetch = realFetch;
      rmSync(dir, { recursive: true, force: true });
    },
  };
};
