// Explicit on purpose: `makeAuth` stays inside the package, so an instance can only be built
// through `Auth.layer` (or `Auth.from`).
export type {
  AdminAccount,
  AuthApi,
  AuthConfig,
  AuthSettings,
  GoogleSignIn,
  McpConnection,
  McpOAuth,
  OAuthClientConfig,
  SessionUser,
  SetRoleResult,
} from "./auth.ts";
export { GOOGLE_SCOPES, SIGN_IN_DONE_PATH } from "./auth.ts";
export type {
  Connections,
  DiscordCheck,
  DiscordReturn,
  LinkInfo,
  LinkOwner,
  LinkStart,
} from "./connections.ts";
export { CONNECT_DISCORD_PATH, CONNECT_DONE_PATH, emailFor } from "./connections.ts";
export { Auth } from "./service.ts";
export {
  MCP_CONSENT_PATH,
  MCP_LOGIN_PATH,
  MCP_OAUTH_METHODS,
  MCP_RESOURCE_PATH,
  type McpOAuthMethod,
} from "./auth-options.ts";
export { isSharedAccountEmail, type SharedAccounts, type AssignResult } from "./shared-accounts.ts";
