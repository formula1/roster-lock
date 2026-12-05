import React from "react";
import ReactDOM from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { createRelayAdmin } from "../index";
import { buildRoutes } from "./App";
import { OAuthConfig } from "./oauth";
import { SessionProvider, useToken } from "./session";

// Build-time: VITE_OAUTH_ISSUER (+ VITE_OAUTH_CLIENT_ID, default
// "relay-admin") when the relay runs with OAUTH_ISSUER - admins sign in
// there. Unset: the relay's own admin accounts.
const issuer = import.meta.env.VITE_OAUTH_ISSUER;
const oauth: OAuthConfig | null = issuer
  ? { issuer, clientId: import.meta.env.VITE_OAUTH_CLIENT_ID || "relay-admin" }
  : null;

const parts = createRelayAdmin({
  apiUrl: `${window.location.origin}/api/v1`,
  basePath: "",
  useToken,
  mode: oauth ? "oauth" : "local",
});
const router = createBrowserRouter(buildRoutes(parts));

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <SessionProvider oauth={oauth}>
      <RouterProvider router={router} />
    </SessionProvider>
  </React.StrictMode>,
);
