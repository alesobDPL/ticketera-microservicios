'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { useDemoMode } from './DemoModeProvider';
import { InlineError } from './InlineError';
import { useSession } from './SessionProvider';
import styles from './TopBar.module.css';

export function TopBar() {
  const { user, status, signOut } = useSession();
  const { active, setActive } = useDemoMode();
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
        {/* En 375 px fuerza la segunda fila, para no cortar la navegación ni "Salir". */}
        <span className={styles.rowBreak} aria-hidden="true" />
        <button className={styles.demo} type="button" role="switch" aria-checked={active} onClick={() => setActive(!active)}>
          <span className={styles.track} aria-hidden="true"><span className={styles.thumb} /></span>
          Modo demo
        </button>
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
