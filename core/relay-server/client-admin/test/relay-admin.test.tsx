import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { createRelayAdmin, RelayAdminMode } from "../src";
import { MATCHMAKER, stubFetch } from "./helpers";

const API = "http://relay.test/api/v1";

// As another admin app mounts it: under /relay, with its own token.
function mount(path: string, mode: RelayAdminMode = "oauth", token: string | null = "admin-token") {
  const parts = createRelayAdmin({ apiUrl: API, basePath: "/relay", useToken: () => token, mode });
  const router = createMemoryRouter([{ path: "/relay", children: parts.routes }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return { parts, router };
}

describe("createRelayAdmin", () => {
  it("offers only the matchmakers in oauth mode", () => {
    const { menu } = createRelayAdmin({ apiUrl: API, basePath: "/relay", useToken: () => null, mode: "oauth" });
    expect(menu).toEqual([{ label: "Matchmakers", path: "/relay/matchmakers", minRole: "admin" }]);
  });

  it("adds users and the account page for the relay's own accounts", () => {
    const { menu } = createRelayAdmin({ apiUrl: API, basePath: "", useToken: () => null, mode: "local" });
    expect(menu.map((item) => item.path)).toEqual(["/matchmakers", "/users", "/account"]);
  });

  it("lists matchmakers from the given API with the host's token, linking under the base path", async () => {
    const calls = stubFetch({ [`GET ${API}/matchmakers`]: () => [MATCHMAKER] });
    mount("/relay/matchmakers");
    expect(await screen.findByText("Winner Stays")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View" })).toHaveAttribute("href", "/relay/matchmakers/mm1");
    expect(calls[0]).toMatchObject({ url: `${API}/matchmakers`, auth: "Bearer admin-token" });
  });

  it("suspends a matchmaker", async () => {
    const calls = stubFetch({
      [`GET ${API}/matchmakers`]: () => [MATCHMAKER],
      [`PUT ${API}/matchmakers/mm1/suspend`]: () => ({ success: true }),
    });
    mount("/relay/matchmakers");
    await userEvent.click(await screen.findByRole("button", { name: "Suspend" }));
    await waitFor(() => expect(calls.some((call) => call.method === "PUT" && call.url.endsWith("/mm1/suspend"))).toBe(true));
  });

  it("has no users page in oauth mode", async () => {
    stubFetch({});
    mount("/relay/users");
    expect(await screen.findByText("Not Found")).toBeInTheDocument();
  });

  it("asks for a sign-in without a token", async () => {
    stubFetch({});
    mount("/relay/matchmakers", "oauth", null);
    expect(await screen.findByText("Forbidden")).toBeInTheDocument();
  });
});
