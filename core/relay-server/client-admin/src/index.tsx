import { RouteObject } from "react-router";
import { configure, RelayAdminOptions } from "./config";
import { Self } from "./pages/account";
import { NotFound } from "./pages/error/notfound";
import { matchMakerRoutes } from "./pages/matchmaker";
import { usersRoutes } from "./pages/users";

export type { RelayAdminMode, RelayAdminOptions } from "./config";

export interface RelayAdminMenuItem {
  label: string;
  /** Absolute - already under basePath. */
  path: string;
  minRole?: "moderator" | "admin";
}

export interface RelayAdminParts {
  /** Relative to basePath: mount them under it. */
  routes: RouteObject[];
  menu: RelayAdminMenuItem[];
}

/**
 * The relay's admin pages, for a host to mount: the relay's own standalone
 * client (src/standalone) or another admin app (the Roster Lock website's
 * admin.roster-lock.com). The host signs in and hands over the token; this
 * never reads build-time env.
 *
 * The shape matches the website's admin-module contract structurally -
 * nothing here depends on it.
 */
export function createRelayAdmin(options: RelayAdminOptions): RelayAdminParts {
  configure(options);
  const base = options.basePath.replace(/\/+$/, "");
  const local = options.mode === "local";

  return {
    routes: [
      ...matchMakerRoutes,
      ...(local ? [...usersRoutes, { path: "account", element: <Self /> }] : []),
      { path: "*", element: <NotFound /> },
    ],
    menu: [
      { label: "Matchmakers", path: `${base}/matchmakers`, minRole: "admin" },
      ...(local ? [
        { label: "Users", path: `${base}/users`, minRole: "admin" as const },
        { label: "Your account", path: `${base}/account`, minRole: "admin" as const },
      ] : []),
    ],
  };
}
