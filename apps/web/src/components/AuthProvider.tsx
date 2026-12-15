"use client";

import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";
import { UserCircle } from "lucide-react";

/** A message the user can act on, whatever went wrong. */
function describeLoginFailure(status: number, body: { message?: string | string[] } | null): string {
  if (status === 401) return "Invalid email or password.";
  if (status === 429) return "Too many sign-in attempts. Please wait a minute and try again.";
  if (status === 400) {
    const message = body?.message;
    return Array.isArray(message) ? message.join(", ") : (message ?? "Please check the details you entered.");
  }
  return "Sign-in is temporarily unavailable. Please try again in a moment.";
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      const token = localStorage.getItem('token');
      if (token) {
        setIsAuthenticated(true);
      }
    } catch (err) {
      console.error("Local storage error:", err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const handleLogin = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get('email') ?? '');
    const password = String(form.get('password') ?? '');

    // The form stays mounted while signing in, so a failed attempt keeps what was typed.
    setIsSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`${API_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });

      const data = await res.json().catch(() => null);
      if (res.ok && data?.access_token) {
        localStorage.setItem('token', data.access_token);
        localStorage.setItem('user', JSON.stringify(data.user));
        setIsAuthenticated(true);
      } else {
        setError(describeLoginFailure(res.status, data));
      }
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return <div className="h-screen w-screen flex items-center justify-center text-white/50">Loading...</div>;
  }

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen min-h-[100dvh] w-full flex items-center justify-center p-3 sm:p-6 py-8 overflow-y-auto bg-[#0a0a0a] bg-[radial-gradient(ellipse_80%_80%_at_50%_-20%,rgba(120,119,198,0.3),rgba(255,255,255,0))]">
        <div className="glass-panel p-5 sm:p-8 md:p-10 max-w-md w-full my-auto flex flex-col items-center rounded-2xl animate-in fade-in zoom-in duration-500">
          <div className="w-16 h-16 sm:w-20 sm:h-20 bg-blue-500/20 rounded-full flex items-center justify-center mb-4 sm:mb-6 shadow-[0_0_30px_rgba(59,130,246,0.3)] shrink-0">
            <UserCircle size={36} className="text-blue-400" />
          </div>

          <h1 className="text-2xl sm:text-3xl font-bold text-white mb-2 text-center">Welcome Back</h1>
          <p className="text-white/60 mb-6 sm:mb-8 text-center text-xs sm:text-sm">Log in to your account.</p>

          <form onSubmit={handleLogin} className="space-y-4 w-full">
            <div>
              <input name="email" type="email" required autoComplete="email" aria-label="Email address" placeholder="Email Address" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-3 text-white focus:outline-none focus:border-blue-500" />
            </div>
            <div>
              <input name="password" type="password" required autoComplete="current-password" aria-label="Password" placeholder="Password" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-3 text-white focus:outline-none focus:border-blue-500" />
            </div>
            {error && (
              <p role="alert" className="text-sm text-red-400">
                {error}
              </p>
            )}
            <button type="submit" disabled={isSubmitting} className="w-full bg-blue-600 hover:bg-blue-500 disabled:opacity-60 disabled:cursor-not-allowed text-white py-3 rounded-lg font-bold transition-colors">
              {isSubmitting ? "Signing in…" : "Sign In"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
