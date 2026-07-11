import * as SecureStore from "expo-secure-store";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";

import { API_URL } from "@/constants/config";
import { syncPushToken } from "@/lib/push";

const TOKEN_KEY = "b2b_token";

export type AuthUser = {
  id: number;
  name: string;
  email: string;
  role: string;
};

type LoginResult = { ok: boolean; error?: string };

type AuthState = {
  token: string | null;
  user: AuthUser | null;
  loading: boolean;
  signingIn: boolean;
  login: (email: string, password: string) => Promise<LoginResult>;
  signup: (data: {
    company: string;
    name: string;
    email: string;
    password: string;
  }) => Promise<LoginResult>;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthState | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const stored = await SecureStore.getItemAsync(TOKEN_KEY);
        if (!stored) return;
        const res = await fetch(`${API_URL}/me`, {
          headers: { Authorization: `Bearer ${stored}` },
        });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (active && data?.user) {
            setToken(stored);
            setUser(data.user);
            return;
          }
        }
        await SecureStore.deleteItemAsync(TOKEN_KEY);
      } catch {
        // Sem rede no boot: mantém deslogado e o usuário tenta novamente.
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(
    async (email: string, password: string): Promise<LoginResult> => {
      setSigningIn(true);
      try {
        const res = await fetch(`${API_URL}/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.success && data?.token) {
          await SecureStore.setItemAsync(TOKEN_KEY, data.token);
          setToken(data.token);
          setUser(data.user ?? null);
          void syncPushToken(data.token);
          return { ok: true };
        }
        return {
          ok: false,
          error: data?.error || "E-mail ou senha inválidos.",
        };
      } catch {
        return {
          ok: false,
          error: "Não foi possível conectar. Verifique sua internet.",
        };
      } finally {
        setSigningIn(false);
      }
    },
    [],
  );

  const signup = useCallback(
    async (data: {
      company: string;
      name: string;
      email: string;
      password: string;
    }): Promise<LoginResult> => {
      setSigningIn(true);
      try {
        const res = await fetch(`${API_URL}/signup`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
        const body = await res.json().catch(() => ({}));
        if (res.ok && body?.success && body?.token) {
          await SecureStore.setItemAsync(TOKEN_KEY, body.token);
          setToken(body.token);
          setUser(body.user ?? null);
          void syncPushToken(body.token);
          return { ok: true };
        }
        return {
          ok: false,
          error: body?.error || "Não foi possível criar a conta.",
        };
      } catch {
        return {
          ok: false,
          error: "Não foi possível conectar. Verifique sua internet.",
        };
      } finally {
        setSigningIn(false);
      }
    },
    [],
  );

  const logout = useCallback(async () => {
    const current = token;
    setToken(null);
    setUser(null);
    await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {});
    if (current) {
      fetch(`${API_URL}/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${current}` },
      }).catch(() => {});
    }
  }, [token]);

  return (
    <AuthContext.Provider
      value={{ token, user, loading, signingIn, login, signup, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth deve ser usado dentro de AuthProvider");
  return ctx;
}
