---
"@project-os/auth": minor
"@project-os/coordinator": minor
"@project-os/contracts": minor
"@project-os/core": minor
"@project-os/web": minor
---

A developer's own coding agent can now use Project knowledge over `/mcp` without holding a Ticket. A signed-in dashboard user is admitted as a person with only the knowledge tools plus `project_for_repo`, and their role must grant `knowledge:read` or `knowledge:update`. Set `MCP_OAUTH` to `cimd` or `dcr` to let agents sign in with OAuth (Google sign-in, then an approval page); unset, `/mcp` takes Worker tokens and dashboard session tokens only. The dashboard's **Connect an agent** page shows each person an `mcp.json` with their own OAuth client id.
