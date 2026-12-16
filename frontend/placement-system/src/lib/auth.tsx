import React, { createContext, useContext, useState, useEffect } from "react";
import { User } from "@workspace/api-client-react";
import { setAuthTokenGetter, setAuthUnauthorizedHandler } from "@workspace/api-client-react";

interface AuthContextType {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  login: (token: string, user: User) => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    const storedToken = localStorage.getItem("placement_token");
    const storedUser = localStorage.getItem("placement_user");

    setAuthTokenGetter(() => localStorage.getItem("placement_token"));
    const clearSession = () => {
      localStorage.removeItem("placement_token");
      localStorage.removeItem("placement_user");
      setToken(null);
      setUser(null);
    };
    setAuthUnauthorizedHandler(clearSession);

    const restoreSession = async () => {
      if (!storedToken || !storedUser) {
        setIsReady(true);
        return;
      }

      try {
        const parsedUser = JSON.parse(storedUser) as User;
        setToken(storedToken);
        setUser(parsedUser);

        const response = await fetch("/api/auth/me", {
          headers: { Authorization: `Bearer ${storedToken}` },
        });
        if (response.status === 401 || response.status === 404) {
          clearSession();
          return;
        }
        if (response.ok) {
          const freshUser = (await response.json()) as User;
          localStorage.setItem("placement_user", JSON.stringify(freshUser));
          setUser(freshUser);
        }
      } catch (e) {
        console.error("Failed to restore user session", e);
        if (!storedUser) {
          localStorage.removeItem("placement_token");
          localStorage.removeItem("placement_user");
        }
      } finally {
        setIsReady(true);
      }
    };

    void restoreSession();
    return () => setAuthUnauthorizedHandler(null);
  }, []);

  const login = (newToken: string, newUser: User) => {
    localStorage.setItem("placement_token", newToken);
    localStorage.setItem("placement_user", JSON.stringify(newUser));
    setToken(newToken);
    setUser(newUser);
  };

  const logout = () => {
    localStorage.removeItem("placement_token");
    localStorage.removeItem("placement_user");
    setToken(null);
    setUser(null);
  };

  if (!isReady) return null; // Or a full screen loader

  return (
    <AuthContext.Provider
      value={{ user, token, isAuthenticated: !!token, login, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};
