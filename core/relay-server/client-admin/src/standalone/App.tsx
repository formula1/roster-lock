import { useEffect, useRef, useState } from "react";
import { Link, Navigate, Outlet, RouteObject, useLocation, useNavigate } from "react-router";
import { RelayAdminParts } from "../index";
import { Login } from "./Login";
import { finishLogin, startLogin } from "./oauth";
import { useSession } from "./session";

// The relay's own admin client, served by the relay at its root: the
// relay admin module mounted at "/", plus signing in.

function safeReturnTo(value: string): string {
  return value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\") ? value : "/";
}

export function buildRoutes(parts: RelayAdminParts): RouteObject[] {
  return [
    { path: "/oauth/callback", element: <Callback /> },
    { path: "/login", element: <LoginPage /> },
    {
      path: "/",
      element: <Layout parts={parts} />,
      children: [
        { index: true, element: <Navigate to="/matchmakers" replace /> },
        ...parts.routes,
      ],
    },
  ];
}

function Layout({ parts }: { parts: RelayAdminParts }) {
  const { session, oauth, logout } = useSession();
  const location = useLocation();
  if (!session) {
    const returnTo = `${location.pathname}${location.search}`;
    if (!oauth) return <Navigate to="/login" replace />;
    return (
      <div>
        <h1>Relay Server</h1>
        <p>Sign in with an admin account.</p>
        <button type="button" onClick={() => void startLogin(oauth, returnTo)}>Sign in</button>
      </div>
    );
  }
  return (
    <div>
      <h1>Relay Server</h1>
      <nav style={{ display: "flex", gap: "1rem" }}>
        {parts.menu.map((item) => <Link key={item.path} to={item.path}>{item.label}</Link>)}
        <div style={{ flexGrow: 1 }} />
        <span>{session.name}</span>
        <button type="button" onClick={logout}>Logout</button>
      </nav>
      {session.passwordExpired && <p>Your password has expired - change it under "Your account".</p>}
      <Outlet />
    </div>
  );
}

function LoginPage() {
  const { oauth, session } = useSession();
  if (oauth || session) return <Navigate to="/" replace />;
  return <Login />;
}

function Callback() {
  const { oauth, finishOAuth } = useSession();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const handled = useRef(false); // StrictMode runs effects twice; the code is single-use

  useEffect(() => {
    if (handled.current || !oauth) return;
    handled.current = true;
    finishLogin(oauth, window.location.search).then(({ session, returnTo }) => {
      if (session.role !== "admin") throw new Error(`${session.name} isn't an admin.`);
      finishOAuth(session);
      navigate(safeReturnTo(returnTo), { replace: true });
    }).catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [oauth, finishOAuth, navigate]);

  if (!oauth) return <Navigate to="/" replace />;
  if (error) {
    return (
      <div>
        <h1>Sign-in failed</h1>
        <p role="alert">{error}</p>
        <a href="/">Try again</a>
      </div>
    );
  }
  return <p>Signing you in…</p>;
}
