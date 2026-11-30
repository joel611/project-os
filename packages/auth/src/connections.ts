import type { ConnectionProvider } from "@project-os/contracts";
import {
  ConnectionsUnavailable,
  type LinkedAccount,
  NotConnected,
  type Person,
  type SharedAccountRef,
  type UserAccessToken,
  UserConnections,
} from "@project-os/core";
import { Effect, Layer } from "effect";
import type { BetterAuth, ProviderEndpoints } from "./auth.ts";
import { isSharedAccountEmail } from "./shared-accounts.ts";

export interface ConnectionsConfig {
  /** Public URL of the Coordinator: the browser opens connect links and OAuth callbacks here. */
  readonly baseURL: string;
  /** Providers with an OAuth client on the Better Auth instance. */
  readonly providers: ReadonlyArray<ConnectionProvider>;
  readonly userInfoUrls: Record<ConnectionProvider, string>;
  /** How long a connect link works. Default 10 minutes. */
  readonly linkTtlSeconds?: number;
  /** The shared account an admin assigned `person` for `provider`, if any. */
  readonly sharedFor?: (
    person: Person,
    provider: ConnectionProvider,
  ) => Promise<
    { readonly id: string; readonly label: string; readonly userId: string } | undefined
  >;
  /**
   * A Discord OAuth client. Set, a link made for a Discord user finishes only once the browser
   * signs in to Discord as that user.
   */
  readonly discord?: ProviderEndpoints & {
    readonly clientId: string;
    readonly clientSecret: string;
  };
}

/** Where the OAuth flow lands the browser when it's done. Served by the Coordinator. */
export const CONNECT_DONE_PATH = "/connect/done";

/** Where Discord returns the browser after the Discord sign-in. Served by the Coordinator. */
export const CONNECT_DISCORD_PATH = "/connect/discord/callback";

/** Holds the Discord sign-in's `state`, so Discord's answer counts only in the browser it began in. */
const DISCORD_STATE_COOKIE = "connect_discord_state";

const who = (person: Person) => person.name ?? person.id;

const CHANNEL_IDENTITY_DOMAIN = "@people.project-os.invalid";

/** One auth user per channel identity; Better Auth wants an email, so it gets a stable fake. */
export const emailFor = (person: Person) =>
  `${person.channelType}-${person.id}${CHANNEL_IDENTITY_DOMAIN}`.toLowerCase();

/** Whether an auth user stands for a person on a channel rather than a dashboard operator. */
export const isChannelIdentityEmail = (email: string) =>
  email.toLowerCase().endsWith(CHANNEL_IDENTITY_DOMAIN);

const CHANNEL_TYPES: ReadonlyArray<string> = ["discord", "email", "chat"];

/**
 * The person a channel identity's auth user stands for (the inverse of `emailFor`). The id comes
 * back lowercased, as `emailFor` stored it: Discord ids are digits, so nothing is lost there.
 */
export const personFromIdentityEmail = (email: string, name?: string): Person | undefined => {
  const e = email.toLowerCase();
  if (!e.endsWith(CHANNEL_IDENTITY_DOMAIN)) return undefined;
  const local = e.slice(0, -CHANNEL_IDENTITY_DOMAIN.length);
  const dash = local.indexOf("-");
  const channelType = local.slice(0, dash);
  const id = local.slice(dash + 1);
  if (dash < 1 || !id || !CHANNEL_TYPES.includes(channelType)) return undefined;
  return {
    channelType: channelType as Person["channelType"],
    id,
    ...(name && name !== id ? { name } : {}),
  };
};

const randomToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
};

/** What `POST /connect/:token` answers: go to the provider (or Discord), carrying these cookies. */
export interface LinkStart {
  readonly redirect: string;
  readonly setCookies: ReadonlyArray<string>;
}

/** Whose account a connect link links: a person on a channel, or a shared account. */
export type LinkOwner =
  | { readonly kind: "person"; readonly person: Person }
  | { readonly kind: "shared"; readonly label: string };

/** What a live connect link's confirm page names. */
export interface LinkInfo {
  readonly provider: ConnectionProvider;
  readonly owner: LinkOwner;
  /** Continuing signs in to Discord first, to show the browser is `owner`. */
  readonly discordCheck: boolean;
}

/** Discord's redirect back to `CONNECT_DISCORD_PATH`, with the request's `Cookie` header. */
export interface DiscordReturn {
  readonly code: string | undefined;
  readonly state: string | undefined;
  readonly error: string | undefined;
  readonly cookie: string | null;
}

/** How a Discord sign-in for a connect link ended. Discord or the provider failing throws. */
export type DiscordCheck =
  | { readonly kind: "matched"; readonly start: LinkStart }
  | { readonly kind: "expired" }
  | { readonly kind: "cancelled" }
  | {
      readonly kind: "someone_else";
      readonly owner: Person;
      readonly signedIn: { readonly id: string; readonly username: string };
    };

/** A connect link as stored: whose auth user gets the account, and for which provider. */
interface Link {
  readonly userId: string;
  readonly provider: ConnectionProvider;
}

const cookieValue = (header: string | null, name: string) =>
  header
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);

/**
 * Account linking on Better Auth. Each person gets an auth user; `/connect` hands out a
 * one-time link that signs the browser in as that user just long enough to run Better Auth's
 * link-social flow, which stores the provider tokens (encrypted) on an `account` row.
 */
export const makeConnections = (auth: BetterAuth, config: ConnectionsConfig) => {
  const configured = new Set<string>(config.providers);
  const linkTtlMs = (config.linkTtlSeconds ?? 600) * 1000;
  const context = () => auth.$context;

  const findUser = async (person: Person) => {
    const ctx = await context();
    return (await ctx.internalAdapter.findUserByEmail(emailFor(person)))?.user ?? null;
  };

  const ensureUser = async (person: Person) => {
    const existing = await findUser(person);
    if (existing) return existing;
    const ctx = await context();
    return ctx.internalAdapter.createUser(
      {
        email: emailFor(person),
        name: who(person),
        emailVerified: false,
      },
      { method: "channel-identity" },
    );
  };

  const findAccount = async (person: Person, provider: ConnectionProvider) => {
    const user = await findUser(person);
    if (!user) return null;
    const ctx = await context();
    const account = (await ctx.internalAdapter.findAccounts(user.id)).find(
      (a) => a.providerId === provider,
    );
    return account ? { user, account } : null;
  };

  /** Each linked account of an auth user, with the provider's own name for it when readable. */
  const linkedAccounts = async (userId: string): Promise<ReadonlyArray<LinkedAccount>> => {
    const ctx = await context();
    const accounts = (await ctx.internalAdapter.findAccounts(userId)).filter((a) =>
      configured.has(a.providerId),
    );
    return Promise.all(
      accounts.map(async (account): Promise<LinkedAccount> => {
        const provider = account.providerId as ConnectionProvider;
        const linked: LinkedAccount = { provider, accountId: account.accountId };
        const url = config.userInfoUrls[provider];
        try {
          const tokens = await auth.api.getAccessToken({
            body: { accountId: account.id, userId },
          });
          const response = await fetch(url, {
            headers: {
              authorization: `Bearer ${tokens.accessToken}`,
              accept: "application/json",
              ...(provider === "github" && { "user-agent": "project-os" }),
            },
            signal: AbortSignal.timeout(5000),
          });
          if (!response.ok) return linked;
          const body = (await response.json()) as Record<string, unknown>;
          const profile = provider === "clickup" ? body.user : body;
          if (!profile || typeof profile !== "object") return linked;
          const info = profile as Record<string, unknown>;
          const id = provider === "google" ? info.sub : info.id;
          if (String(id) !== account.accountId) return linked;
          const identity =
            provider === "google" ? info.email : provider === "github" ? info.login : info.username;
          const valid =
            typeof identity === "string" &&
            identity.length <= 254 &&
            (provider === "google"
              ? /^[A-Za-z0-9.+_-]+@[A-Za-z0-9.-]+$/.test(identity)
              : provider === "github"
                ? /^[A-Za-z0-9-]{1,39}$/.test(identity)
                : /^[\p{L}\p{N}_.@ -]{1,100}$/u.test(identity));
          return valid ? { ...linked, displayIdentity: identity } : linked;
        } catch {
          return linked;
        }
      }),
    );
  };

  /** A fresh access token for one of an auth user's linked accounts, or null once it's dead. */
  const tokenOf = async (userId: string, provider: ConnectionProvider) => {
    const ctx = await context();
    const account = (await ctx.internalAdapter.findAccounts(userId)).find(
      (a) => a.providerId === provider,
    );
    if (!account) return null;
    // Refreshes first when the stored token is (nearly) expired.
    return auth.api
      .getAccessToken({ body: { accountId: account.id, userId } })
      .then((tokens): UserAccessToken => ({
        accessToken: tokens.accessToken,
        expiresAt: tokens.accessTokenExpiresAt
          ? new Date(tokens.accessTokenExpiresAt).toISOString()
          : null,
        scopes: tokens.scopes,
      }))
      .catch(() => null);
  };

  /** A one-time link that runs `provider`'s OAuth flow for an auth user, when opened. */
  const connectLink = async (userId: string, provider: ConnectionProvider) => {
    const token = randomToken();
    const ctx = await context();
    const link: Link = { userId, provider };
    await ctx.internalAdapter.createVerificationValue({
      identifier: `connect:${token}`,
      value: JSON.stringify(link),
      expiresAt: new Date(Date.now() + linkTtlMs),
    });
    return `${config.baseURL}/connect/${token}`;
  };

  const unavailable = (provider: ConnectionProvider) =>
    new ConnectionsUnavailable({
      message: `${provider} accounts can't be linked here: no OAuth client is configured.`,
    });

  const service: UserConnections["Service"] = {
    connectUrl: (person, provider) =>
      configured.has(provider)
        ? Effect.promise(async () => connectLink((await ensureUser(person)).id, provider))
        : Effect.fail(unavailable(provider)),

    list: (person) =>
      Effect.promise(async (): Promise<ReadonlyArray<LinkedAccount>> => {
        const user = await findUser(person);
        return user ? linkedAccounts(user.id) : [];
      }),

    disconnect: (person, provider) =>
      Effect.promise(async () => {
        const found = await findAccount(person, provider);
        if (!found) return false;
        const ctx = await context();
        await ctx.internalAdapter.deleteAccount(found.account.id);
        return true;
      }),

    accessToken: (person, provider) =>
      Effect.gen(function* () {
        if (!configured.has(provider)) return yield* unavailable(provider);
        const notConnected = (message: string, sharedAccount?: SharedAccountRef) =>
          new NotConnected({
            provider,
            personId: person.id,
            message,
            ...(sharedAccount && { sharedAccount }),
          });
        const found = yield* Effect.promise(() => findAccount(person, provider));
        if (!found) {
          // Never linked their own: the shared account an admin assigned them, if any.
          const shared = yield* Effect.promise(async () => config.sharedFor?.(person, provider));
          if (!shared) {
            return yield* notConnected(`${who(person)} has not linked a ${provider} account.`);
          }
          const ref = (identity?: string): SharedAccountRef => ({
            id: shared.id,
            label: shared.label,
            ...(identity && { identity }),
          });
          const sharedToken = yield* Effect.promise(() => tokenOf(shared.userId, provider));
          if (!sharedToken) {
            return yield* notConnected(
              `The shared ${provider} account "${shared.label}" has expired or was revoked; an admin needs to connect it again.`,
              ref(),
            );
          }
          const identity = yield* Effect.promise(
            async () =>
              (await linkedAccounts(shared.userId)).find((a) => a.provider === provider)
                ?.displayIdentity,
          );
          return { ...sharedToken, sharedAccount: ref(identity) };
        }
        const token = yield* Effect.promise(() => tokenOf(found.user.id, provider));
        if (!token) {
          return yield* notConnected(
            `The ${provider} link for ${who(person)} has expired or was revoked; it needs connecting again.`,
          );
        }
        return token;
      }),
  };

  /** The link a stored verification holds, unless it has expired. */
  const linkIn = (
    verification: { readonly expiresAt: Date; readonly value: string } | null | undefined,
  ): Link | null =>
    verification && new Date(verification.expiresAt).getTime() >= Date.now()
      ? (JSON.parse(verification.value) as Link)
      : null;

  /** Takes a stored link out of the table, so it works once. Null when unknown, used or expired. */
  const redeem = async (identifier: string): Promise<Link | null> => {
    const ctx = await context();
    return linkIn(await ctx.internalAdapter.consumeVerificationValue(identifier));
  };

  const ownerOf = async (userId: string): Promise<LinkOwner | undefined> => {
    const ctx = await context();
    const user = await ctx.internalAdapter.findUserById(userId);
    if (!user) return undefined;
    const person = personFromIdentityEmail(user.email, user.name);
    if (person) return { kind: "person", person };
    return isSharedAccountEmail(user.email) ? { kind: "shared", label: user.name } : undefined;
  };

  const { discord } = config;
  const discordRedirect = `${config.baseURL}${CONNECT_DISCORD_PATH}`;
  const isDiscordUser = (owner: LinkOwner) =>
    owner.kind === "person" && owner.person.channelType === "discord";

  /** Who a live link is for, without using it up: link previews and scanners open links. */
  const describeLink = async (token: string): Promise<LinkInfo | null> => {
    const ctx = await context();
    const link = linkIn(await ctx.internalAdapter.findVerificationValue(`connect:${token}`));
    const owner = link && (await ownerOf(link.userId));
    return link && owner
      ? {
          provider: link.provider,
          owner,
          discordCheck: discord !== undefined && isDiscordUser(owner),
        }
      : null;
  };

  /** Signs the browser in as the link's auth user just long enough to start the provider flow. */
  const toProvider = async ({ userId, provider }: Link): Promise<LinkStart> => {
    const ctx = await context();
    const session = await ctx.internalAdapter.createSession(userId);
    const done = `${config.baseURL}${CONNECT_DONE_PATH}?provider=${provider}`;
    try {
      const { headers, response } = await auth.api.linkSocialAccount({
        body: {
          provider,
          callbackURL: done,
          errorCallbackURL: done,
          disableRedirect: true,
        },
        headers: new Headers({ authorization: `Bearer ${session.token}` }),
        returnHeaders: true,
      });
      return { redirect: response.url, setCookies: headers.getSetCookie() };
    } finally {
      // The provider flow no longer needs the session: the link target travels in the state.
      // Also on failure, so a link that never reached the provider leaves no live session.
      // The token stays used either way; the person runs /connect again.
      await ctx.internalAdapter.deleteSession(session.token);
    }
  };

  /** Sends the browser to Discord, carrying the link under a `state` only this browser holds. */
  const toDiscord = async (link: Link, client: NonNullable<typeof discord>): Promise<LinkStart> => {
    const state = randomToken();
    const ctx = await context();
    await ctx.internalAdapter.createVerificationValue({
      identifier: `connect-discord:${state}`,
      value: JSON.stringify(link),
      expiresAt: new Date(Date.now() + linkTtlMs),
    });
    const authorize = new URL(client.authorizationUrl);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: client.clientId,
      scope: "identify",
      redirect_uri: discordRedirect,
      state,
    }).toString();
    const secure = config.baseURL.startsWith("https://") ? "; Secure" : "";
    return {
      redirect: authorize.toString(),
      setCookies: [
        `${DISCORD_STATE_COOKIE}=${state}; Path=${CONNECT_DISCORD_PATH}; Max-Age=${linkTtlMs / 1000}; HttpOnly; SameSite=Lax${secure}`,
      ],
    };
  };

  /** The Discord user who signed in, from Discord's authorization code. */
  const discordUser = async (client: NonNullable<typeof discord>, code: string) => {
    const tokenResponse = await fetch(client.tokenUrl, {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa(`${client.clientId}:${client.clientSecret}`)}`,
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: discordRedirect,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!tokenResponse.ok) {
      throw new Error(`Discord code exchange failed (${tokenResponse.status})`);
    }
    const { access_token } = (await tokenResponse.json()) as { access_token?: string };
    const me = await fetch(client.userInfoUrl, {
      headers: { authorization: `Bearer ${access_token}`, accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!me.ok) throw new Error(`Discord user lookup failed (${me.status})`);
    const user = (await me.json()) as { id?: unknown; username?: unknown };
    if (typeof user.id !== "string") throw new Error("Discord did not say who signed in");
    return {
      id: user.id,
      username: typeof user.username === "string" ? user.username : user.id,
    };
  };

  /**
   * Redeems a connect link (the confirm page's Continue). A link for a Discord user goes to
   * Discord first when a Discord client is set; every other link goes straight to the provider.
   */
  const startLink = async (token: string): Promise<LinkStart | null> => {
    const link = await redeem(`connect:${token}`);
    const owner = link && (await ownerOf(link.userId));
    if (!link || !owner) return null;
    return discord && isDiscordUser(owner) ? toDiscord(link, discord) : toProvider(link);
  };

  /** Discord's answer: the provider flow starts only if the browser is the link's own Discord user. */
  const finishDiscordCheck = async (back: DiscordReturn): Promise<DiscordCheck> => {
    if (!discord || !back.state || cookieValue(back.cookie, DISCORD_STATE_COOKIE) !== back.state) {
      return { kind: "expired" };
    }
    const link = await redeem(`connect-discord:${back.state}`);
    const owner = link && (await ownerOf(link.userId));
    if (!link || owner?.kind !== "person") return { kind: "expired" };
    if (back.error || !back.code) return { kind: "cancelled" };
    const signedIn = await discordUser(discord, back.code);
    if (signedIn.id !== owner.person.id) {
      return { kind: "someone_else", owner: owner.person, signedIn };
    }
    return { kind: "matched", start: await toProvider(link) };
  };

  return {
    service,
    layer: Layer.succeed(UserConnections, service),
    describeLink,
    startLink,
    finishDiscordCheck,
    /** For shared accounts, which are auth users of their own rather than channel people. */
    forUser: { linkedAccounts, connectLink, accessToken: tokenOf },
  };
};

export type Connections = ReturnType<typeof makeConnections>;
