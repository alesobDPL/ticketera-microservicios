import type { EmailPreview as EmailPreviewData } from '@ticketera/contracts';
import styles from './EmailPreview.module.css';

export function EmailPreview({ email }: { email: EmailPreviewData | null }) {
  if (!email) {
    return <p className={styles.status}>Enviando…</p>;
  }

  return (
    <div className={styles.preview}>
      <dl>
        <div>
          <dt>Para</dt>
          <dd>{email.to}</dd>
        </div>
        <div>
          <dt>Asunto</dt>
          <dd>{email.subject}</dd>
        </div>
      </dl>
      {email.status !== 'FAILED' && <p className={styles.body}>{email.text}</p>}
      {email.status === 'PENDING' && <p className={styles.status}>Enviando…</p>}
      {email.status === 'FAILED' && (
        <p className={styles.failed}>No pudimos enviar el correo; tus entradas siguen aquí</p>
      )}
    </div>
  );
}
