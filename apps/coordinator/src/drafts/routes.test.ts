import { describe, expect, it } from "vite-plus/test";
import { draftPage } from "./routes.ts";

const draft = {
  id: "d1",
  ticketId: "t1",
  to: "a@b.co",
  subject: "<b>Hi</b>",
  body: "Hello & bye",
  createdAt: "2026-12-04T00:00:00.000Z",
};

describe("draft page", () => {
  it("escapes the text and leaves out Cc when there is none", () => {
    const html = draftPage(draft);
    expect(html).toContain("&lt;b&gt;Hi&lt;/b&gt;");
    expect(html).toContain("Hello &amp; bye");
    expect(html).not.toContain("Cc:");
  });

  it("shows Cc when there is one", () => {
    expect(draftPage({ ...draft, cc: "c@d.co" })).toContain("<b>Cc:</b> c@d.co");
  });
});
