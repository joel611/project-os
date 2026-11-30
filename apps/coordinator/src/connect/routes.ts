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

/** Markup that is safe to send: `html` makes it, and escapes every string put in. */
interface Html {
  readonly markup: string;
}

const html = (strings: TemplateStringsArray, ...values: ReadonlyArray<string | Html>): Html => ({
  markup: String.raw(
    { raw: strings },
    ...values.map((v) => (typeof v === "string" ? escape(v) : v.markup)),
  ),
});

const join = (parts: ReadonlyArray<Html>): Html => ({
  markup: parts.map((part) => part.markup).join(""),
});

const NOTHING = join([]);

const text = (paragraph: string) => html`<p>${paragraph}</p>`;

/** "Discord user Ada (id 1234)": the name is the person's own choice, so the id goes with it. */
const personLabel = (person: Person) =>
  person.name
    ? html`${CHANNELS[person.channelType]} user <strong>${person.name}</strong> (id ${person.id})`
    : html`${CHANNELS[person.channelType]} user with id <strong>${person.id}</strong>`;

// The dashboard's colors (apps/web/src/index.css). Everything is inline: the page loads nothing.
const STYLE = `
:root{color-scheme:light dark;--bg:#f7f8fa;--card:#fff;--fg:#101828;--muted:#5b6478;--panel:#f2f4f7;--border:#e4e7ec;--primary:#4f46e5;--on-primary:#fff;--warn:#93370d;--warn-bg:#fffaeb;--warn-border:#fedf89}
@media (prefers-color-scheme:dark){:root{--bg:#0b0d12;--card:#12151c;--fg:#f2f4f7;--muted:#9aa3b4;--panel:#191d27;--border:#242936;--primary:#8b93ff;--on-primary:#0b0d12;--warn:#fec84b;--warn-bg:#241a07;--warn-border:#5c4310}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:var(--bg);color:var(--fg);font:16px/1.55 "Geist Variable",Geist,system-ui,sans-serif;overflow-wrap:anywhere}
header{display:flex;align-items:center;gap:.6rem;padding:.9rem 1.25rem;background:var(--card);border-bottom:1px solid var(--border);font-weight:650;letter-spacing:-.01em}
header span{width:1.1rem;height:1.1rem;border-radius:.3rem;background:var(--primary)}
main{max-width:30rem;margin:3rem auto;padding:0 1rem}
section{background:var(--card);border:1px solid var(--border);border-radius:.875rem;padding:1.75rem}
h1{margin:0 0 1rem;font-size:1.35rem;line-height:1.3;letter-spacing:-.015em;text-wrap:balance}
p{margin:0 0 .9rem}
section>:last-child{margin-bottom:0}
.who{padding:.85rem 1rem;background:var(--panel);border:1px solid var(--border);border-radius:.625rem}
.warn{padding:.85rem 1rem;color:var(--warn);background:var(--warn-bg);border:1px solid var(--warn-border);border-radius:.625rem;font-size:.9375rem}
.note{color:var(--muted);font-size:.9375rem}
form{margin:1.25rem 0 0}
button{width:100%;padding:.7rem 1rem;font:inherit;font-weight:600;color:var(--on-primary);background:var(--primary);border:0;border-radius:.625rem;cursor:pointer}
button:hover{filter:brightness(1.08)}
button:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
`;

const page = (status: number, title: string, content: ReadonlyArray<Html>) =>
  new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · ProjectOS</title><style>${STYLE}</style><body><header><span aria-hidden="true"></span>ProjectOS</header><main><section><h1>${escape(title)}</h1>${join(content).markup}</section></main></body></html>`,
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
    text("Connect links work once, for 10 minutes. Run /connect again in Discord for a new one."),
  ]);

const confirmContent = ({ provider, owner, discordCheck }: LinkInfo): ReadonlyArray<Html> => {
  const label = PROVIDER_LABELS[provider];
  if (owner.kind === "shared") {
    return [
      html`<p class="who">
        This links a ${label} account to the shared account <strong>${owner.label}</strong>, which
        an admin set up on the dashboard.
      </p>`,
      html`<p class="warn">
        Continue only if you started this from the dashboard: everyone assigned this shared account
        works with the ${label} account you connect.
      </p>`,
    ];
  }
  return [
    html`<p class="who">This links a ${label} account to ${personLabel(owner.person)}.</p>`,
    html`<p class="warn">
      If that is not you, stop and close this page. Whoever sent you this link would get access to
      the ${label} account you connect.
    </p>`,
    discordCheck
      ? html`<p class="note">
          Continue asks you to sign in to Discord first, to check that you are this person.
        </p>`
      : NOTHING,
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
            text(
              `Linking your ${label} account failed (${String(query.error)}). Run /connect again in Discord to retry.`,
            ),
          ])
        : page(200, `${label} account connected`, [
            text("You can close this tab and go back to Discord."),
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
          text(
            "Something went wrong reaching Discord or the provider. Nothing was linked, and this link is now used up. Run /connect again in Discord for a new one.",
          ),
        ]);
      }
      switch (check.kind) {
        case "matched":
          return redirectTo(check.start);
        case "expired":
          return expired();
        case "cancelled":
          return page(400, "Discord sign-in cancelled", [
            text("Nothing was linked. Run /connect again in Discord to retry."),
          ]);
        case "someone_else":
          return page(403, "This link is for someone else", [
            html`<p class="who">
              This link is for ${personLabel(check.owner)}, but you signed in to Discord as
              <strong>${check.signedIn.username}</strong> (id ${check.signedIn.id}). Nothing was
              linked, and the link no longer works.
            </p>`,
            text(
              "If someone sent you this link, don't use it. If it is yours, run /connect again in Discord.",
            ),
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
        [
          ...confirmContent(link),
          html`<form method="post" action="/connect/${encodeURIComponent(params.token)}">
            <button type="submit">Continue</button>
          </form>`,
        ],
      );
    })
    .post("/connect/:token", async ({ params }) => {
      const start = await startLink(params.token).catch((error: unknown) => {
        console.error("connect: starting the provider flow failed", error);
        return undefined;
      });
      if (start === undefined) {
        return page(502, "Couldn't start linking", [
          text(
            "Something went wrong reaching the provider. This link is now used up. Run /connect again in Discord for a new one.",
          ),
        ]);
      }
      return start ? redirectTo(start) : expired();
    });
