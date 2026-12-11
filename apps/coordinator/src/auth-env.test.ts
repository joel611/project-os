import { describe, expect, it } from "vite-plus/test";
import { authConfigFromEnv, serviceTokenFromEnv } from "./auth-env.ts";

const base = { baseURL: "http://localhost:8080" };

describe("authConfigFromEnv", () => {
  it("refuses to start without BETTER_AUTH_SECRET, set or blank", () => {
    expect(() => authConfigFromEnv({}, base)).toThrow(/BETTER_AUTH_SECRET is required/);
    expect(() => authConfigFromEnv({ BETTER_AUTH_SECRET: "  " }, base)).toThrow(
      /BETTER_AUTH_SECRET is required/,
    );
  });

  it("seeds the admin and allows the listed emails", () => {
    const config = authConfigFromEnv(
      {
        BETTER_AUTH_SECRET: "s",
        ADMIN_EMAIL: "ops@example.com",
        ADMIN_PASSWORD: "pw-pw-pw-pw",
        ADMIN_EMAILS: "ada@example.com, bob@example.com,",
      },
      base,
    );
    expect(config.admin).toEqual({ email: "ops@example.com", password: "pw-pw-pw-pw" });
    expect(config.allowedEmails).toEqual(["ada@example.com", "bob@example.com"]);
    expect(config.allowedDomains).toEqual([]);
  });

  it("turns MCP OAuth on by the method MCP_OAUTH names, only where people can sign in", () => {
    const ready = {
      BETTER_AUTH_SECRET: "s",
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "secret",
    };
    const web = { ...base, webOrigins: ["http://localhost:5173"] };
    expect(authConfigFromEnv(ready, web).mcpOAuth).toBeUndefined();
    expect(authConfigFromEnv({ ...ready, MCP_OAUTH: "off" }, web).mcpOAuth).toBeUndefined();
    expect(authConfigFromEnv({ ...ready, MCP_OAUTH: " CIMD " }, web).mcpOAuth).toBe("cimd");
    expect(authConfigFromEnv({ ...ready, MCP_OAUTH: "dcr" }, web).mcpOAuth).toBe("dcr");
    expect(() => authConfigFromEnv({ ...ready, MCP_OAUTH: "magic" }, web)).toThrow(
      /MCP_OAUTH must be one of cimd, dcr or off, not "magic"/,
    );
    expect(() =>
      authConfigFromEnv({ ...ready, GOOGLE_CLIENT_ID: "", MCP_OAUTH: "cimd" }, web),
    ).toThrow(/MCP_OAUTH needs PUBLIC_URL, WEB_ORIGIN and GOOGLE_CLIENT_ID/);
    expect(() => authConfigFromEnv({ ...ready, MCP_OAUTH: "cimd" }, base)).toThrow(/WEB_ORIGIN/);
    expect(() => authConfigFromEnv({ ...ready, MCP_OAUTH: "cimd" }, { webOrigins: ["x"] })).toThrow(
      /PUBLIC_URL/,
    );
  });

  it("reads the Google sign-in domains, comma-separated", () => {
    const config = authConfigFromEnv(
      { BETTER_AUTH_SECRET: "s", GOOGLE_ALLOWED_DOMAINS: " acme.com, acme.io ,," },
      base,
    );
    expect(config.allowedDomains).toEqual(["acme.com", "acme.io"]);
  });

  it("asks Google for mail read access only when the Email Digest is on", () => {
    const env = { BETTER_AUTH_SECRET: "s", GOOGLE_CLIENT_ID: "g", GOOGLE_CLIENT_SECRET: "gs" };
    expect(authConfigFromEnv(env, base).google?.scopes).toBeUndefined();
    const on = authConfigFromEnv({ ...env, EMAIL_DIGEST: "true" }, base).google?.scopes;
    expect(on).toContain("https://www.googleapis.com/auth/gmail.readonly");
    expect(on).toContain("https://www.googleapis.com/auth/drive.readonly");
    // No Google client: nothing to scope.
    expect(
      authConfigFromEnv({ BETTER_AUTH_SECRET: "s", EMAIL_DIGEST: "true" }, base).google,
    ).toBeUndefined();
  });

  it("links accounts with whichever OAuth clients are fully set", () => {
    const config = authConfigFromEnv(
      {
        BETTER_AUTH_SECRET: "s",
        GOOGLE_CLIENT_ID: "g",
        GOOGLE_CLIENT_SECRET: "gs",
        GITHUB_CLIENT_ID: "h",
      },
      base,
    );
    expect(config.google).toEqual({ clientId: "g", clientSecret: "gs" });
    expect(config.github).toBeUndefined();
    expect(config.admin).toBeUndefined();
    expect(config.allowedEmails).toEqual([]);
    const both = authConfigFromEnv(
      { BETTER_AUTH_SECRET: "s", GITHUB_CLIENT_ID: "h", GITHUB_CLIENT_SECRET: "hs" },
      base,
    );
    expect(both.github).toEqual({ clientId: "h", clientSecret: "hs" });
    expect(both.clickup).toBeUndefined();
    const clickup = authConfigFromEnv(
      { BETTER_AUTH_SECRET: "s", CLICKUP_CLIENT_ID: "c", CLICKUP_CLIENT_SECRET: "cs" },
      base,
    );
    expect(clickup.clickup).toEqual({ clientId: "c", clientSecret: "cs" });
  });

  it("refuses to start without COORDINATOR_SERVICE_TOKEN", () => {
    expect(() => serviceTokenFromEnv({})).toThrow(/COORDINATOR_SERVICE_TOKEN is required/);
    expect(serviceTokenFromEnv({ COORDINATOR_SERVICE_TOKEN: " tok " })).toBe("tok");
  });

  it("refuses an admin email without a password", () => {
    expect(() =>
      authConfigFromEnv({ BETTER_AUTH_SECRET: "s", ADMIN_EMAIL: "ops@example.com" }, base),
    ).toThrow(/ADMIN_PASSWORD/);
  });
});
