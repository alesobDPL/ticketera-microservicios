import styles from './InlineError.module.css';

export function InlineError({
  message = 'No pudimos cargar los eventos.',
  onRetry,
}: { message?: string; onRetry?: () => void }) {
  return (
    <div className={styles.error}>
      <p role="alert">{message}</p>
      {onRetry && (
        <button className={styles.retry} type="button" onClick={onRetry}>Reintentar</button>
      )}
    </div>
  );
}
