import Link from 'next/link';
import styles from './TopBar.module.css';

export function TopBar() {
  return (
    <header className={styles.bar}>
      <span className={styles.logo}>Ticketera<span>.</span></span>
      <nav aria-label="Principal">
        <Link className={styles.link} href="/" aria-current="page">Eventos</Link>
      </nav>
    </header>
  );
}
