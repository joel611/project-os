import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { authPlugins } from "./src/auth-options.ts";

/**
 * Config for the Better Auth CLI, which generates the Drizzle schema (`bun run auth:generate`).
 * It only reads the options to pick tables and columns, so the database is never queried.
 */
export const auth = betterAuth({
  baseURL: "https://coordinator.example",
  database: drizzleAdapter({} as never, { provider: "sqlite" }),
  emailAndPassword: { enabled: true },
  // Both registration methods are on so the generated schema has every OAuth table.
  plugins: authPlugins([], { method: "cimd", baseURL: "https://coordinator.example" }),
});
