import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { createRelayAdmin } from "../src";
import { buildRoutes } from "../src/standalone/App";
import { OAuthConfig } from "../src/standalone/oauth";
import { SessionProvider, useToken } from "../src/standalone/session";
import { MATCHMAKER, stubFetch } from "./helpers";

const ORIGIN = window.location.origin;
const API = `${ORIGIN}/api/v1`;
const ISSUER = "http://oauth.test";
const OAUTH: OAuthConfig = { issuer: ISSUER, clientId: "relay-admin" };

function renderStandalone(path: string, oauth: OAuthConfig | null) {
  const parts = createRelayAdmin({ apiUrl: API, basePath: "", useToken, mode: oauth ? "oauth" : "local" });
  const router = createMemoryRouter(buildRoutes(parts), { initialEntries: [path] });
  render(<SessionProvider oauth={oauth}><RouterProvider router={router} /></SessionProvider>);
  return router;
}

describe("standalone, the relay's own accounts", () => {
  it("signs in with a username and password, then shows the matchmakers", async () => {
    const calls = stubFetch({
      [`POST ${API}/admin/login`]: () => ({ token: "relay-jwt", passwordExpired: false }),
      [`GET ${API}/matchmakers`]: () => [MATCHMAKER],
    });
    const router = renderStandalone("/", null);
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));

    await userEvent.type(screen.getByLabelText("Username"), "hello");
    await userEvent.type(screen.getByLabelText("Password"), "world");
    await userEvent.click(screen.getByRole("button", { name: "Login" }));

    expect(await screen.findByText("Winner Stays")).toBeInTheDocument();
    expect(JSON.parse(calls[0].body!)).toEqual({ username: "hello", password: "world" });
    expect(calls.at(-1)!.auth).toBe("Bearer relay-jwt");
    expect(screen.getByRole("link", { name: "Users" })).toBeInTheDocument();
  });
});

describe("standalone, OAuth", () => {
  const METADATA = {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/api/oauth/token`,
    userinfo_endpoint: `${ISSUER}/api/oauth/userinfo`,
  };
  const issuerRoutes = (role: string) => ({
    [`GET ${ISSUER}/.well-known/oauth-authorization-server`]: () => METADATA,
    [`POST ${ISSUER}/api/oauth/token`]: () => ({ access_token: "issuer-token", token_type: "Bearer", expires_in: 3600 }),
    [`GET ${ISSUER}/api/oauth/userinfo`]: () => ({ sub: "u1", preferred_username: "root", role }),
    [`GET ${API}/matchmakers`]: () => [MATCHMAKER],
  });

  it("sends the browser to the issuer with PKCE", async () => {
    stubFetch(issuerRoutes("admin"));
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, origin: ORIGIN, assign });
    renderStandalone("/matchmakers", OAUTH);

    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    const url = new URL(assign.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code", client_id: "relay-admin", redirect_uri: `${ORIGIN}/oauth/callback`, code_challenge_method: "S256",
    });
    const pending = JSON.parse(sessionStorage.getItem("relay-admin:oauth-pending")!);
    expect(url.searchParams.get("state")).toBe(pending.state);
    expect(pending.returnTo).toBe("/matchmakers");
  });

  function visitCallback(state = "s1") {
    sessionStorage.setItem("relay-admin:oauth-pending", JSON.stringify({ state: "s1", verifier: "v".repeat(43), returnTo: "/matchmakers" }));
    const search = `?code=c1&state=${state}&iss=${encodeURIComponent(ISSUER)}`;
    vi.stubGlobal("location", { ...window.location, origin: ORIGIN, search });
    return renderStandalone(`/oauth/callback${search}`, OAUTH);
  }

  it("redeems the code with the verifier and shows the matchmakers", async () => {
    const calls = stubFetch(issuerRoutes("admin"));
    const router = visitCallback();
    expect(await screen.findByText("Winner Stays")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/matchmakers");
    const token = new URLSearchParams(calls.find((call) => call.method === "POST")!.body);
    expect(Object.fromEntries(token)).toMatchObject({ code: "c1", client_id: "relay-admin", code_verifier: "v".repeat(43) });
    expect(calls.at(-1)!.auth).toBe("Bearer issuer-token");
    expect(screen.queryByRole("link", { name: "Users" })).not.toBeInTheDocument();
  });

  it("refuses an account that isn't an admin", async () => {
    stubFetch(issuerRoutes("moderator"));
    visitCallback();
    expect(await screen.findByRole("alert")).toHaveTextContent("root isn't an admin.");
    expect(sessionStorage.getItem("relay-admin:session")).toBeNull();
  });

  it("refuses a state this tab didn't start, without redeeming", async () => {
    const calls = stubFetch(issuerRoutes("admin"));
    visitCallback("forged");
    expect(await screen.findByRole("alert")).toHaveTextContent("didn't match");
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });
});
