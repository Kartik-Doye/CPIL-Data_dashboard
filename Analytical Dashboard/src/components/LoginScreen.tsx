import React, { useState } from 'react';
import { Flame, Lock, User, AlertTriangle, Loader2, ShieldCheck } from 'lucide-react';
import { FrontendAuthUser, setApiCsrfToken } from '../lib/apiClient';

interface LoginScreenProps {
  dbAuthMigrated: boolean;
  onLoginSuccess: (user: FrontendAuthUser, dbAuthMigrated: boolean) => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ dbAuthMigrated, onLoginSuccess }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('Enter both username and password.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const payload = await res.json();
      if (!res.ok || !payload?.user) {
        throw new Error(payload?.error || `Sign-in failed (HTTP ${res.status}).`);
      }
      setApiCsrfToken(payload.csrfToken || null);
      onLoginSuccess(payload.user as FrontendAuthUser, Boolean(payload.dbAuthMigrated ?? dbAuthMigrated));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
        <div className="h-1.5 w-full bg-linear-to-r from-amber-500 via-orange-500 to-rose-500" />
        <div className="p-7">
          <div className="flex items-center gap-3 mb-6">
            <div className="h-11 w-11 rounded-xl bg-linear-to-tr from-amber-600 to-orange-500 flex items-center justify-center shadow-sm">
              <Flame className="w-6 h-6 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
                GO Gas Executive Suite
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Role-Scoped Multi-User Operations Portal
              </p>
            </div>
          </div>

          {!dbAuthMigrated && (
            <div className="mb-4 rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Database multi-user tables pending migration. Sign in with the bootstrap admin account and run{' '}
                <code className="font-mono font-semibold">npm run db:migrate</code>.
              </span>
            </div>
          )}

          {error && (
            <div className="mb-4 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Username
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Enter your assigned username"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 pl-9 pr-3 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 pl-9 pr-3 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-xl bg-orange-600 hover:bg-orange-500 disabled:opacity-60 text-white font-semibold py-2.5 text-sm transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-sm"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              <span>{submitting ? 'Signing In...' : 'Sign In Securely'}</span>
            </button>
          </form>

          <p className="mt-5 text-[11px] text-slate-400 dark:text-slate-500 text-center">
            Sessions use HttpOnly cookies with CSRF verification and automatic lockout protection.
          </p>
        </div>
      </div>
    </div>
  );
};
