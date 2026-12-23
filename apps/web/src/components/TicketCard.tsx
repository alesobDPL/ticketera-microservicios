'use client';

import type { Ticket, TicketVerifyResult } from '@ticketera/contracts';
import { useState } from 'react';
import { formatEventDate } from '../lib/format';
import { verifyTicket } from '../lib/tickets';
import { InlineError } from './InlineError';
import styles from './TicketCard.module.css';

type VerifyState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'result'; result: TicketVerifyResult }
  | { kind: 'error' };

const resultMessages: Record<TicketVerifyResult, string> = {
  valid: 'Entrada válida',
  already_used: 'Esta entrada ya se usó',
  demo_expired: 'Demo vencida: esta entrada ya no vale',
  invalid: 'El código no es válido',
};

function ResultIcon({ result }: { result: TicketVerifyResult }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {result === 'valid' && <path d="m4 12 5 5L20 6" />}
      {result === 'already_used' && (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 6v6l4 2" />
        </>
      )}
      {result === 'demo_expired' && (
        <>
          <path d="M12 2 2 20h20Z" />
          <path d="M12 9v4" />
          <path d="M12 16.5v.01" />
        </>
      )}
      {result === 'invalid' && (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="m8 8 8 8m0-8-8 8" />
        </>
      )}
    </svg>
  );
}

export function TicketCard({ ticket }: { ticket: Ticket }) {
  const [state, setState] = useState<VerifyState>({ kind: 'idle' });
  const checking = state.kind === 'checking';

  async function onVerify() {
    if (!ticket.qrPayload) return;
    setState({ kind: 'checking' });
    try {
      const response = await verifyTicket(ticket.id, ticket.qrPayload);
      setState({ kind: 'result', result: response.result });
    } catch {
      setState({ kind: 'error' });
    }
  }

  return (
    <article className={styles.card}>
      <div className={styles.details}>
        <time className={styles.date} dateTime={ticket.event.startsAt}>
          {formatEventDate(ticket.event.startsAt)}
        </time>
        <h3 className={styles.title}>{ticket.event.name}</h3>
        <p className={styles.seat}>Asiento {ticket.seat.label}</p>
      </div>

      {ticket.demoExpired ? (
        <span className={styles.chip}>Demo vencida</span>
      ) : (
        <>
          {ticket.qrImage && (
            <div className={styles.qr}>
              <img src={ticket.qrImage} alt={`QR de la entrada, asiento ${ticket.seat.label}`} />
            </div>
          )}
          <p className={styles.code}>{ticket.code}</p>
          <button
            type="button"
            className={styles.verify}
            disabled={checking}
            aria-busy={checking}
            onClick={onVerify}
          >
            Probar validación
          </button>
          {state.kind === 'result' && (
            <p className={styles.region} role="status" aria-live="polite">
              <ResultIcon result={state.result} />
              {resultMessages[state.result]}
            </p>
          )}
          {state.kind === 'error' && <InlineError message="No pudimos validar la entrada." onRetry={onVerify} />}
        </>
      )}
    </article>
  );
}
