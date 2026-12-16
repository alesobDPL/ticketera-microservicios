import type { Metadata } from 'next';
import { LoginForm } from '../../components/LoginForm';
import styles from './page.module.css';

export const metadata: Metadata = { title: 'Entrar | Ticketera.' };

type LoginPageProps = {
  searchParams: Promise<{ next?: string | string[]; motivo?: string | string[] }>;
};

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const { next, motivo } = await searchParams;
  const fixedLoginEnabled = process.env.FIXED_LOGIN_ENABLED === 'true';

  return (
    <main className={styles.main}>
      <section className={styles.panel} aria-labelledby="login-heading">
        <h1 className={styles.heading} id="login-heading">Entrar</h1>
        {motivo === 'sesion' && <p role="status" className={styles.notice}>Tu sesión terminó</p>}
        <LoginForm next={typeof next === 'string' ? next : '/'} fixedLoginEnabled={fixedLoginEnabled} />
      </section>
    </main>
  );
}
