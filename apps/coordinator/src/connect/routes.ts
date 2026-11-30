import {
  CONNECT_DISCORD_PATH,
  type DiscordCheck,
  type DiscordReturn,
  type LinkInfo,
  type LinkStart,
} from "@project-os/auth";
import { type Person, PROVIDER_LABELS } from "@project-os/core";
import { Elysia } from "elysia";

export interface ConnectDeps {
  /** Who a live connect link is for, without using it up; null when unknown, used, or expired. */
  readonly describeLink: (token: string) => Promise<LinkInfo | null>;
  /** Redeems a one-time connect link; null when unknown, used, or expired. */
  readonly startLink: (token: string) => Promise<LinkStart | null>;
  /** Discord's redirect back, for a link whose browser must be the link's Discord user. */
  readonly finishDiscordCheck: (back: DiscordReturn) => Promise<DiscordCheck>;
}

const LABELS: Record<string, string> = {
  google: "Google",
  github: "GitHub",
  clickup: "ClickUp",
};

const CHANNELS: Record<Person["channelType"], string> = {
  discord: "Discord",
  email: "Email",
  chat: "Chat",
};

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** "Discord user Ada (id 1234)": the name is the person's own choice, so the id goes with it. */
const personLabel = (person: Person) =>
  `${CHANNELS[person.channelType]} user ${person.name ? `${person.name} (id ${person.id})` : `with id ${person.id}`}`;

const page = (status: number, title: string, paragraphs: ReadonlyArray<string>, extra = "") =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title><body style="font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.4rem">${escape(title)}</h1>${paragraphs.map((p) => `<p>${escape(p)}</p>`).join("")}${extra}</body>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    },
  );

const expired = () =>
  page(410, "This link has expired", [
    "Connect links work once, for 10 minutes. Run /connect again in Discord for a new one.",
  ]);

const confirmText = ({ provider, owner, discordCheck }: LinkInfo) => {
  const label = PROVIDER_LABELS[provider];
  if (owner.kind === "shared") {
    return [
      `This links a ${label} account to the shared account ${owner.label}, which an admin set up on the dashboard.`,
      `Continue only if you started this from the dashboard: everyone assigned this shared account works with the ${label} account you connect.`,
    ];
  }
  return [
    `This links a ${label} account to ${personLabel(owner.person)}.`,
    `If that is not you, stop and close this page. Whoever sent you this link would get access to the ${label} account you connect.`,
    ...(discordCheck
      ? ["Continue asks you to sign in to Discord first, to check that you are this person."]
      : []),
  ];
};

const redirectTo = (start: LinkStart) => {
  const headers = new Headers({ location: start.redirect, "cache-control": "no-store" });
  for (const cookie of start.setCookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
};

/**
 * Account linking for people on channels: `/connect` in Discord replies with a one-time
 * `/connect/:token` link. Opening it only shows a confirm page that names whose account it
 * becomes: `GET` has no side effects, so link previews and scanners can't use up the token. The
 * button `POST`s the same URL, which signs the browser in as that person and redirects to the
 * provider; the provider returns to Better Auth's callback, which lands on `/connect/done`. With
 * a Discord OAuth client set, a link for a Discord user goes to Discord first, and only a
 * browser signed in to Discord as that user goes on to the provider.
 */
export const connectRoutes = ({ describeLink, startLink, finishDiscordCheck }: ConnectDeps) =>
  new Elysia({ name: "connect-routes" })
    .get("/connect/done", ({ query }) => {
      const label = LABELS[String(query.provider)] ?? "Your";
      return query.error
        ? page(400, "That didn't work", [
            `Linking your ${label} account failed (${String(query.error)}). Run /connect again in Discord to retry.`,
          ])
        : page(200, `${label} account connected`, [
            "You can close this tab and go back to Discord.",
          ]);
    })
    .get(CONNECT_DISCORD_PATH, async ({ query, request }) => {
      const check = await finishDiscordCheck({
        code: query.code,
        state: query.state,
        error: query.error,
        cookie: request.headers.get("cookie"),
      }).catch((error: unknown) => {
        console.error("connect: checking the Discord sign-in failed", error);
        return undefined;
      });
      if (check === undefined) {
        return page(502, "Couldn't check your Discord account", [
          "Something went wrong reaching Discord or the provider. Nothing was linked, and this link is now used up. Run /connect again in Discord for a new one.",
        ]);
      }
      switch (check.kind) {
        case "matched":
          return redirectTo(check.start);
        case "expired":
          return expired();
        case "cancelled":
          return page(400, "Discord sign-in cancelled", [
            "Nothing was linked. Run /connect again in Discord to retry.",
          ]);
        case "someone_else":
          return page(403, "This link is for someone else", [
            `This link is for ${personLabel(check.owner)}, but you signed in to Discord as ${check.signedIn.username} (id ${check.signedIn.id}). Nothing was linked, and the link no longer works.`,
            "If someone sent you this link, don't use it. If it is yours, run /connect again in Discord.",
          ]);
      }
    })
    .get("/connect/:token", async ({ params }) => {
      const link = await describeLink(params.token);
      if (!link) return expired();
      const label = PROVIDER_LABELS[link.provider];
      return page(
        200,
        link.owner.kind === "shared"
          ? `Connect a shared ${label} account`
          : `Connect your ${label} account`,
        confirmText(link),
        `<form method="post" action="/connect/${escape(encodeURIComponent(params.token))}"><button type="submit" style="font:inherit;padding:.5rem 1rem">Continue</button></form>`,
      );
    })
    .post("/connect/:token", async ({ params }) => {
      const start = await startLink(params.token).catch((error: unknown) => {
        console.error("connect: starting the provider flow failed", error);
        return undefined;
      });
      if (start === undefined) {
        return page(502, "Couldn't start linking", [
          "Something went wrong reaching the provider. This link is now used up. Run /connect again in Discord for a new one.",
        ]);
      }
      return start ? redirectTo(start) : expired();
    });
