'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import { button, Spinner } from './ui';

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'signup') await api.signup(email, password);
      else await api.login(email, password);
      router.push('/app');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
      setBusy(false);
    }
  };

  return (
    <div className="paper-grain flex min-h-screen items-center justify-center px-6">
      <div className="w-full max-w-sm">
        <Link href="/" className="mb-10 block font-serif text-2xl tracking-tight text-ink-900">
          Marginalia
        </Link>
        <h1 className="font-serif text-[28px] leading-tight text-ink-900">
          {mode === 'signup' ? 'Create your library' : 'Welcome back'}
        </h1>
        <p className="mt-2 text-sm text-ink-500">
          {mode === 'signup'
            ? 'Your documents stay yours. Nothing is shared, ever.'
            : 'Sign in to your documents and their answers.'}
        </p>

        <form onSubmit={submit} className="mt-8 space-y-3">
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium uppercase tracking-[0.08em] text-ink-400">Email</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="w-full rounded-lg border border-ink-900/10 bg-white/70 px-3 py-2.5 text-sm outline-none transition focus:border-ink-900/40"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium uppercase tracking-[0.08em] text-ink-400">Password</span>
            <input
              type="password"
              required
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="w-full rounded-lg border border-ink-900/10 bg-white/70 px-3 py-2.5 text-sm outline-none transition focus:border-ink-900/40"
            />
            {mode === 'signup' ? <span className="mt-1 block text-xs text-ink-400">At least 12 characters.</span> : null}
          </label>

          {error ? <p className="rounded-lg bg-ember-pale px-3 py-2 text-xs text-ember">{error}</p> : null}

          <button type="submit" disabled={busy} className={`${button.primary} w-full`}>
            {busy ? <Spinner /> : null}
            {mode === 'signup' ? 'Create account' : 'Sign in'}
          </button>
        </form>

        <p className="mt-6 text-sm text-ink-500">
          {mode === 'signup' ? (
            <>
              Already have an account?{' '}
              <Link href="/login" className="text-ink-900 underline decoration-ink-900/30 underline-offset-4">
                Sign in
              </Link>
            </>
          ) : (
            <>
              No account yet?{' '}
              <Link href="/signup" className="text-ink-900 underline decoration-ink-900/30 underline-offset-4">
                Create one
              </Link>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
