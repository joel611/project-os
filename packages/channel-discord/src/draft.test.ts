import { createReplyApp } from "./reply.ts";
import { describe, expect, it } from "vite-plus/test";
import { draftComponents, draftEmbed } from "./draft.ts";

const draft = { to: "a@b.co", subject: "Re: Hi", body: "Hello" };

describe("draft email message", () => {
  it("shows subject, recipients and body, and says nothing was sent", () => {
    const embed = draftEmbed({ ...draft, cc: "c@d.co" });
    expect(embed.title).toBe("✉️ Re: Hi");
    expect(embed.description).toBe("Hello");
    expect(embed.fields.map((f) => f.name)).toEqual(["To", "Cc"]);
    expect(embed.footer.text).toContain("Nothing has been sent");
  });

  it("keeps long text within Discord's limits", () => {
    const embed = draftEmbed({ ...draft, subject: "s".repeat(500), body: "x".repeat(9000) });
    expect(embed.title.length).toBeLessThanOrEqual(256);
    expect(embed.description.length).toBeLessThanOrEqual(4096);
  });

  it("offers a link button only for an http(s) page", () => {
    expect(draftComponents(draft)).toEqual([]);
    expect(draftComponents({ ...draft, openUrl: "javascript:alert(1)" })).toEqual([]);
    expect(
      draftComponents({ ...draft, openUrl: "https://x.test/drafts/1" })[0]!.components,
    ).toEqual([{ type: 2, style: 5, label: "Open in email", url: "https://x.test/drafts/1" }]);
  });
});

describe("draft over /reply", () => {
  const body = { channelType: "discord", channelId: "c1", content: "hi", draft };
  const send = (app: ReturnType<typeof createReplyApp>) =>
    app.handle(
      new Request("http://localhost/reply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  it("answers 501 when the adapter can't post message components", async () => {
    expect((await send(createReplyApp(async () => {}))).status).toBe(501);
  });
});
