import { useQuery } from "@tanstack/react-query";
import { type Action, allows, type PermissionMap, type Resource } from "@project-os/contracts";
import { api } from "./api.ts";
import { SLOW_MS } from "./polling.ts";

/** Where a member lands: the one page of the dashboard that is theirs. */
export const MY_TICKETS_PATH = "/mine";

/** A Project's page, its settings, and the New project form (`/projects/new`). */
const PROJECT_PAGE = /^\/projects\/[^/]+(\/settings)?$/;

/**
 * Whether a member may be on this path: My tickets, its ticket pages, their own mailbox, chats,
 * and the Project pages when `permissions` let them read Projects.
 */
export const memberMayVisit = (pathname: string, permissions: PermissionMap = {}): boolean =>
  pathname === "/email" ||
  pathname === "/chat" ||
  pathname.startsWith("/chat/") ||
  pathname === MY_TICKETS_PATH ||
  pathname.startsWith(`${MY_TICKETS_PATH}/`) ||
  (allows(permissions, "project", "read") && PROJECT_PAGE.test(pathname));

/** Whether the signed-in role may do `action` on `resource`; false until `GET /me` answers. */
export const useCan = <R extends Resource>(resource: R, action: Action<R>): boolean => {
  const viewer = useViewer().data;
  return viewer ? allows(viewer.permissions, resource, action) : false;
};

/** Who is signed in (`GET /me`): an Operator, or a member who sees only their own tickets. */
export const useViewer = () =>
  useQuery({ queryKey: ["me"], queryFn: api.me, refetchInterval: SLOW_MS });
