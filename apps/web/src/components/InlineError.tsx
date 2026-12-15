import styles from './InlineError.module.css';

export function InlineError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className={styles.error}>
      <p role="alert">No pudimos cargar los eventos.</p>
      <button className={styles.retry} type="button" onClick={onRetry}>Reintentar</button>
    </div>
  );
}
