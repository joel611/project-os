import { draftMailto, type EmailDraft, getDraft } from "@project-os/core";
import { Effect } from "effect";
import { Elysia } from "elysia";
import type { McpServices } from "../mcp/tools.ts";

export interface DraftDeps {
  readonly run: <A>(effect: Effect.Effect<A, never, McpServices>) => Promise<A>;
}

const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const page = (title: string, inner: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 16px;color:#1d1d1f}a.btn{display:inline-block;background:#5865f2;color:#fff;padding:.6rem 1rem;border-radius:8px;text-decoration:none}pre{white-space:pre-wrap;background:#f4f4f5;padding:1rem;border-radius:8px}@media(prefers-color-scheme:dark){body{background:#111;color:#eee}pre{background:#222}}</style></head><body>${inner}</body></html>`;

const html = (status: number, body: string) =>
  new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      // The page's own script is the only one that runs.
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
    },
  });

/** The page that opens a draft in the visitor's mail client, and shows it if that fails. */
export const draftPage = (draft: EmailDraft) => {
  const mailto = draftMailto(draft);
  return page(
    `Draft: ${draft.subject}`,
    `<h1>Draft reply</h1>
<p>Opening your email app. Nothing has been sent. Your own signature is added by your email app.</p>
<p><a class="btn" id="open" href="${escapeHtml(mailto)}">Open in email app</a></p>
<p><b>To:</b> ${escapeHtml(draft.to)}${draft.cc ? `<br><b>Cc:</b> ${escapeHtml(draft.cc)}` : ""}<br><b>Subject:</b> ${escapeHtml(draft.subject)}</p>
<pre>${escapeHtml(draft.body)}</pre>
<p>If nothing opened, copy the text above into a new email.</p>
<script>setTimeout(function(){location.href=document.getElementById("open").href},50)</script>`,
  );
};

/**
 * `GET /drafts/:id`: the link behind a draft's "Open in email" button. Discord link buttons
 * only take http(s) URLs, so this page hands off to `mailto:`. The unguessable id in the link is
 * the only credential, like a signed file link; the draft expires.
 */
export const draftRoutes = ({ run }: DraftDeps) =>
  new Elysia({ name: "draft-routes" }).get("/drafts/:id", async ({ params }) => {
    const draft = await run(
      getDraft(params.id).pipe(Effect.catchTag("DraftNotFound", () => Effect.undefined)),
    );
    return draft
      ? html(200, draftPage(draft))
      : html(
          404,
          page("Draft not found", "<h1>Draft not found</h1><p>This draft link has expired.</p>"),
        );
  });
