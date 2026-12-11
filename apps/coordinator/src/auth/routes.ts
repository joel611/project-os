import {
  type GoogleSignIn,
  MCP_CONSENT_PATH,
  MCP_LOGIN_PATH,
  type McpOAuth,
  SIGN_IN_DONE_PATH,
} from "@project-os/auth";
import { Elysia } from "elysia";

export interface AuthDeps {
  readonly handler: (request: Request) => Promise<Response>;
  /** Dashboard sign-in with Google. Omitted: the dashboard offers email and password only. */
  readonly googleSignIn?: GoogleSignIn | undefined;
  /** MCP OAuth (`MCP_OAUTH`). Omitted: no `/oauth/*` pages and no discovery documents. */
  readonly mcpOAuth?: McpOAuth | undefined;
}

const redirect = (location: string, cookies: ReadonlyArray<string> = []) => {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
};

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (body: string, status = 200) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
      `<title>Connect a coding agent</title>` +
      `<body style="font:16px system-ui;max-width:28rem;margin:4rem auto;padding:0 1rem">${body}</body>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        // The consent page must never be framed: a click on it grants access.
        "content-security-policy": "frame-ancestors 'none'; form-action 'self'",
        "x-frame-options": "DENY",
      },
    },
  );

/** The scopes a client asks for, from the signed query, for the consent page. */
const requestedScopes = (query: string) =>
  (new URLSearchParams(query).get("scope") ?? "").split(/\s+/).filter(Boolean);

/**
 * Better Auth at `/api/auth/*`, plus Google sign-in for the dashboard. Google returns to this
 * origin, where the dashboard can't read the session, so `/sign-in/done` hands it over as a
 * one-time token in the redirect back to the dashboard.
 */
export const authRoutes = ({ handler, googleSignIn, mcpOAuth }: AuthDeps) =>
  new Elysia({ name: "auth-routes" })
    .all("/api/auth/*", ({ request }) => handler(request))
    .get("/sign-in/providers", () => ({
      google: googleSignIn !== undefined,
      googleDomains: googleSignIn?.domains ?? [],
    }))
    .get("/sign-in/google", async ({ set }) => {
      if (!googleSignIn) {
        set.status = 404;
        return { error: "GoogleSignInNotConfigured" };
      }
      const start = await googleSignIn.start();
      return redirect(start.redirect, start.setCookies);
    })
    .get(SIGN_IN_DONE_PATH, async ({ request, set }) => {
      if (!googleSignIn) {
        set.status = 404;
        return { error: "GoogleSignInNotConfigured" };
      }
      return redirect(await googleSignIn.handoff(request));
    })
    // Discovery documents (RFC 8414, RFC 9728) live at the origin root; Better Auth serves them.
    .get("/.well-known/*", ({ request, set }) => {
      if (!mcpOAuth) {
        set.status = 404;
        return { error: "McpOAuthNotConfigured" };
      }
      return handler(request);
    })
    // Better Auth sends a person here to sign in, with the signed authorization query. Once they
    // have a session the same query goes back to the authorization endpoint.
    .get(MCP_LOGIN_PATH, async ({ request, set }) => {
      if (!mcpOAuth || !googleSignIn) {
        set.status = 404;
        return { error: "McpOAuthNotConfigured" };
      }
      const query = new URL(request.url).search.slice(1);
      if (await mcpOAuth.hasSession(request)) return redirect(mcpOAuth.authorizeUrl(query));
      const start = await googleSignIn.start(query);
      return redirect(start.redirect, start.setCookies);
    })
    .get(MCP_CONSENT_PATH, async ({ request, set }) => {
      if (!mcpOAuth) {
        set.status = 404;
        return { error: "McpOAuthNotConfigured" };
      }
      const query = new URL(request.url).search.slice(1);
      const name = await mcpOAuth.clientName(new URLSearchParams(query).get("client_id") ?? "");
      const scopes = requestedScopes(query)
        .map((scope) => `<li>${escapeHtml(scope)}</li>`)
        .join("");
      return page(
        `<h1>Connect ${escapeHtml(name)}?</h1>` +
          `<p>It will act as you on this Coordinator, over MCP: read and update Project knowledge ` +
          `you may reach. Only approve a coding agent you started.</p>` +
          `<p>Requested access:</p><ul>${scopes}</ul>` +
          `<form method="post" action="${MCP_CONSENT_PATH}">` +
          `<input type="hidden" name="query" value="${escapeHtml(query)}">` +
          `<button name="decision" value="approve">Approve</button> ` +
          `<button name="decision" value="deny">Deny</button></form>`,
      );
    })
    .post(
      MCP_CONSENT_PATH,
      async ({ request, set }) => {
        if (!mcpOAuth) {
          set.status = 404;
          return { error: "McpOAuthNotConfigured" };
        }
        // A form on another site must not be able to approve a client on the person's behalf.
        const origin = request.headers.get("origin");
        if (origin !== null && origin !== mcpOAuth.origin) {
          return page("<p>This request came from another site.</p>", 403);
        }
        const form = await request.formData();
        // A missing field reads "null", which no signature matches.
        const query = String(form.get("query"));
        const approve = form.get("decision") === "approve";
        try {
          return redirect(await mcpOAuth.consent(request, approve, query));
        } catch {
          return page(
            "<p>This request expired or isn't yours. Start again from your agent.</p>",
            400,
          );
        }
      },
      { parse: "none" },
    );
