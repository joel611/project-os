import { PERMISSION_STATEMENTS, ROLE_GRANTS, ROLES } from "@project-os/contracts";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import {
  admin,
  bearer,
  genericOAuth,
  type GenericOAuthConfig,
  jwt,
  oneTimeToken,
} from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";

const ac = createAccessControl(PERMISSION_STATEMENTS);

/** The dashboard roles as Better Auth access-control roles; `ROLE_GRANTS` is the one table. */
export const accessRoles = {
  admin: ac.newRole({ ...ROLE_GRANTS.admin } as never),
  member: ac.newRole({ ...ROLE_GRANTS.member } as never),
} satisfies Record<(typeof ROLES)[number], unknown>;

/**
 * Plugins decide Better Auth's tables. The runtime instance (`auth.ts`) and the CLI config
 * (`auth.config.ts`, which generates the Drizzle schema in `@project-os/db-sqlite`) both use
 * them, so the generated schema matches what runs. The OAuth provider list is the only
 * runtime-dependent part.
 */
/**
 * How MCP clients sign in with OAuth (`MCP_OAUTH`): `cimd` takes a client that names itself by an
 * HTTPS URL to its Client ID Metadata Document (what the MCP spec pins); `dcr` takes any client
 * that registers itself (Dynamic Client Registration, no authentication) for older clients.
 */
export const MCP_OAUTH_METHODS = ["cimd", "dcr"] as const;
export type McpOAuthMethod = (typeof MCP_OAUTH_METHODS)[number];

export interface McpOAuthOptions {
  readonly method: McpOAuthMethod;
  /** The public URL of this Coordinator: pages and the `/mcp` resource hang off it. */
  readonly baseURL: string;
}

/** Where the OAuth flow sends a person to sign in and to approve a client. */
export const MCP_LOGIN_PATH = "/oauth/login";
export const MCP_CONSENT_PATH = "/oauth/consent";
export const MCP_RESOURCE_PATH = "/mcp";

const mcpPlugins = ({ method, baseURL }: McpOAuthOptions) => [
  jwt(),
  mcp({
    loginPage: `${baseURL}${MCP_LOGIN_PATH}`,
    consentPage: `${baseURL}${MCP_CONSENT_PATH}`,
    resource: `${baseURL}${MCP_RESOURCE_PATH}`,
    ...(method === "dcr" && {
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
    }),
  }),
  ...(method === "cimd"
    ? [cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" })]
    : []),
];

export const authPlugins = (
  oauthProviders: ReadonlyArray<GenericOAuthConfig>,
  mcpOAuth?: McpOAuthOptions,
) => [
  genericOAuth({ config: [...oauthProviders] }),
  bearer(),
  // Hands a Google sign-in's session from the Coordinator's origin to the dashboard's.
  oneTimeToken({ disableClientRequest: true, storeToken: "hashed" }),
  // Adds `user.role` (default `member`). Roles and permissions are enforced by the Coordinator's
  // route guard; the plugin's own `/admin/*` endpoints grant no role anything, so they stay shut.
  admin({ ac, roles: accessRoles, defaultRole: "member", adminRoles: ["admin"] }),
  ...(mcpOAuth ? mcpPlugins(mcpOAuth) : []),
];
