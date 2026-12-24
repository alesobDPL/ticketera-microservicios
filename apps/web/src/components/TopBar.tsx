'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { InlineError } from './InlineError';
import { useSession } from './SessionProvider';
import styles from './TopBar.module.css';

export function TopBar() {
  const { user, status, signOut } = useSession();
  const [departure, setDeparture] = useState<'idle' | 'pending' | 'error'>('idle');
  const pathname = usePathname();

  async function handleSignOut() {
    setDeparture('pending');
    try {
      await signOut();
      setDeparture('idle');
    } catch {
      setDeparture('error');
    }
  }

  return (
    <>
      <header className={styles.bar}>
        <span className={styles.logo}>Ticketera<span>.</span></span>
        <nav className={styles.nav} aria-label="Principal">
          <Link className={styles.link} href="/" aria-current={pathname === '/' ? 'page' : undefined}>Eventos</Link>
          {status === 'ready' && user && (
            <Link className={styles.link} href="/tickets" aria-current={pathname === '/tickets' ? 'page' : undefined}>
              Mis entradas
            </Link>
          )}
        </nav>
        <div className={styles.session}>
          {status === 'ready' && (user ? (
            <>
              <span className={styles.user}>{user.name}</span>
              <button className={styles.signOut} type="button" onClick={handleSignOut} disabled={departure === 'pending'}>
                Salir
              </button>
            </>
          ) : <Link className={styles.link} href="/login">Entrar</Link>)}
        </div>
      </header>
      {user && departure === 'error' && <InlineError message="No pudimos cerrar la sesión." />}
    </>
  );
}
