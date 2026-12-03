import { describe, expect, it } from "vite-plus/test";
import { channelNameFrom, slugFrom } from "./channel-name.ts";

describe("channelNameFrom", () => {
  it("lowercases and hyphenates", () => {
    expect(channelNameFrom("Beta Launch!")).toBe("beta-launch");
    expect(channelNameFrom("  Q4 -- Plans & Goals ")).toBe("q4-plans-goals");
  });
  it("is empty when nothing usable is left", () => {
    expect(channelNameFrom("!!!")).toBe("");
  });
  it("caps at 100 characters without a trailing hyphen", () => {
    const name = channelNameFrom(`${"a".repeat(99)} b`);
    expect(name.length).toBeLessThanOrEqual(100);
    expect(name.endsWith("-")).toBe(false);
  });
});

describe("slugFrom", () => {
  it("matches the channel spelling, capped at 64", () => {
    expect(slugFrom("Acme Site")).toBe("acme-site");
    expect(slugFrom("x".repeat(80))).toHaveLength(64);
  });
});
