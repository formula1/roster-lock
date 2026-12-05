import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { RELAY_API } from "../globals/api";
import { OAuthConfig, OAuthSession } from "./oauth";

// The standalone client's signed-in admin, in either of the relay's auth
// modes:
//  - local: the relay's own admin accounts (username/password, a relay JWT
//    refreshed hourly)
//  - oauth: an access token from the relay's OAuth issuer, kept for the tab
//    (sessionStorage) until it expires

export interface Session {
  token: string;
  name: string;
  /** oauth only - epoch ms. */
  expiresAt?: number;
  /** local only - the relay asks for a new password. */
  passwordExpired?: boolean;
}

interface SessionContextValue {
  session: Session | null;
  oauth: OAuthConfig | null;
  /** local mode */
  login(username: string, password: string): Promise<void>;
  /** oauth mode, from the callback page */
  finishOAuth(session: OAuthSession): void;
  logout(): void;
}

const SessionContext = createContext<SessionContextValue | null>(null);
const OAUTH_SESSION_KEY = "relay-admin:session";

function loadOAuthSession(): Session | null {
  try {
    const session = JSON.parse(sessionStorage.getItem(OAUTH_SESSION_KEY) ?? "null") as Session | null;
    return session && (session.expiresAt ?? 0) > Date.now() ? session : null;
  } catch {
    return null;
  }
}

export function SessionProvider({ oauth, children, initialSession }: {
  oauth: OAuthConfig | null,
  children: ReactNode,
  initialSession?: Session | null,
}) {
  const [session, setSession] = useState<Session | null>(
    () => initialSession !== undefined ? initialSession : oauth ? loadOAuthSession() : null,
  );

  useEffect(() => {
    if (!oauth) return;
    try {
      if (session) sessionStorage.setItem(OAUTH_SESSION_KEY, JSON.stringify(session));
      else sessionStorage.removeItem(OAUTH_SESSION_KEY);
    } catch {
      // storage blocked - the session lasts until reload
    }
  }, [oauth, session]);

  // oauth: signed out when the token expires. local: refresh the relay JWT
  // hourly.
  useEffect(() => {
    if (!session) return;
    if (session.expiresAt !== undefined) {
      const timer = window.setTimeout(() => setSession(null), Math.max(0, session.expiresAt - Date.now()));
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(async () => {
      try {
        const { token } = await RELAY_API.auth.refresh({ authToken: session.token });
        setSession({ ...session, token });
      } catch {
        setSession(null);
      }
    }, 60 * 60 * 1000);
    return () => window.clearTimeout(timer);
  }, [session]);

  const login = useCallback(async (username: string, password: string) => {
    const response = await RELAY_API.auth.login({ username, password });
    setSession({ token: response.token, name: username, passwordExpired: response.passwordExpired });
  }, []);
  const finishOAuth = useCallback((next: OAuthSession) => {
    setSession({ token: next.token, name: next.name, expiresAt: next.expiresAt });
  }, []);
  const logout = useCallback(() => setSession(null), []);

  const value = useMemo(() => ({ session, oauth, login, finishOAuth, logout }), [session, oauth, login, finishOAuth, logout]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside <SessionProvider>");
  return value;
}

export function useToken(): string | null {
  return useSession().session?.token ?? null;
}
