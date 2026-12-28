'use client';

import { ApiErrorSchema, ERROR_CODES, type Me } from '@ticketera/contracts';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { enterAsGuest, login } from '../lib/session';
import { InlineError } from './InlineError';
import { useSession } from './SessionProvider';
import styles from './LoginForm.module.css';

type LoginMethod = 'demo' | 'credentials';
type LoginState =
  | { status: 'idle' }
  | { status: 'pending'; method: LoginMethod }
  | { status: 'error'; field: 'password' | 'form'; message: string };

function internalDestination(next: string): string {
  if (!next.startsWith('/') || next.startsWith('//')) return '/';

  try {
    const url = new URL(next, window.location.origin);
    if (url.origin !== window.location.origin || url.pathname.startsWith('//')) return '/';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/';
  }
}

export function LoginForm({ next, fixedLoginEnabled }: { next: string; fixedLoginEnabled: boolean }) {
  const router = useRouter();
  const { setUser } = useSession();
  const [state, setState] = useState<LoginState>({ status: 'idle' });
  const pending = state.status === 'pending';
  const passwordError = state.status === 'error' && state.field === 'password';

  async function enter(method: LoginMethod, authenticate: () => Promise<Me['user']>) {
    if (pending) return;
    setState({ status: 'pending', method });
    try {
      setUser(await authenticate());
      router.push(internalDestination(next));
      setState({ status: 'idle' });
    } catch (error) {
      const apiError = ApiErrorSchema.safeParse(error);
      if (apiError.success && apiError.data.error.code === 'invalid_credentials' && method === 'credentials') {
        setState({ status: 'error', field: 'password', message: ERROR_CODES.invalid_credentials.message });
        return;
      }
      const limited = apiError.success && apiError.data.error.code === 'guest_limit_reached';
      setState({
        status: 'error',
        field: 'form',
        message: limited ? ERROR_CODES.guest_limit_reached.message : 'No pudimos iniciar sesión. Prueba de nuevo.',
      });
    }
  }

  function submitCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void enter('credentials', () => login(String(fields.get('email')), String(fields.get('password'))));
  }

  return (
    <div className={styles.options}>
      <button
        className={styles.primary}
        type="button"
        disabled={pending}
        aria-label="Entrar como demo"
        onClick={() => void enter('demo', enterAsGuest)}
      >
        {state.status === 'pending' && state.method === 'demo' && (
          <span className={styles.spinner} role="status" aria-label="Entrando" />
        )}
        Entrar como demo
      </button>
      {fixedLoginEnabled && (
        <form className={styles.form} onSubmit={submitCredentials}>
          <label className={styles.field}>
            Correo
            <input name="email" type="email" autoComplete="username" required disabled={pending} />
          </label>
          <label className={styles.field}>
            Contraseña
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              maxLength={200}
              required
              disabled={pending}
              aria-invalid={passwordError || undefined}
              aria-describedby={passwordError ? 'login-password-error' : undefined}
            />
          </label>
          {passwordError && (
            <div id="login-password-error"><InlineError message={state.message} /></div>
          )}
          <button className={styles.secondary} type="submit" disabled={pending} aria-label="Entrar">
            {state.status === 'pending' && state.method === 'credentials' && (
              <span className={styles.spinner} role="status" aria-label="Entrando" />
            )}
            Entrar
          </button>
        </form>
      )}
      {state.status === 'error' && state.field === 'form' && <InlineError message={state.message} />}
    </div>
  );
}
