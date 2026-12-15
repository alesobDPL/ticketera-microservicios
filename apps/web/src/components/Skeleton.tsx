import styles from './Skeleton.module.css';

export function Skeleton({ variant }: { variant: 'featured' | 'default' }) {
  return (
    <div className={styles.skeleton} data-variant={variant} aria-hidden="true">
      <div className={styles.details}>
        <div className={styles.date} />
        <div className={styles.title} />
        <div className={styles.venue} />
      </div>
      <div className={styles.footer}><div className={styles.price} /></div>
    </div>
  );
}
