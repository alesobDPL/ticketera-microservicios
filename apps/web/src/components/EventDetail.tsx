'use client';

import {
  ApiErrorSchema, ERROR_CODES, MAX_SEATS_PER_HOLD, type EventSummary, type Reservation, type SeatMapResponse,
} from '@ticketera/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatEventDate } from '../lib/format';
import { getPaymentKey } from '../lib/payment-key';
import { createHold, fetchActiveHold, fetchEvent, fetchSeatMap, payReservation, releaseHold } from '../lib/reservations';
import { enterAsGuest } from '../lib/session';
import { usePolling } from '../lib/use-polling';
import { useDemoMode } from './DemoModeProvider';
import { HoldTimer } from './HoldTimer';
import { InlineError } from './InlineError';
import { PurchaseSummary } from './PurchaseSummary';
import { SeatMap } from './SeatMap';
import { useSession } from './SessionProvider';
import { Skeleton } from './Skeleton';
import styles from './EventDetail.module.css';

type PlanState = {
  map: SeatMapResponse | null;
  selected: string[];
  hold: Reservation | null;
  expired: boolean;
  notice?: string;
  conflict?: string;
};

function removeUnavailable(plan: PlanState, seats: string[]): PlanState {
  if (!seats.length) return plan;
  return {
    ...plan,
    selected: plan.selected.filter((seat) => !seats.includes(seat)),
    conflict: `Esos asientos ya no están disponibles: ${seats.join(', ')}`,
  };
}

function applyMap(plan: PlanState, map: SeatMapResponse): PlanState {
  const available = new Set(map.seats.filter(({ status }) => status === 'available').map(({ seatId }) => seatId));
  return removeUnavailable({ ...plan, map }, plan.selected.filter((seat) => !available.has(seat)));
}

function applyHold(plan: PlanState, hold: Reservation | null): PlanState {
  if (hold) {
    if (plan.hold?.id === hold.id && plan.hold.status === hold.status) return plan;
    return { ...plan, hold, selected: [], expired: false, notice: 'Retomaste tu reserva', conflict: undefined };
  }
  if (!plan.hold) return plan;
  return { ...plan, hold: null, expired: true, notice: undefined };
}

function isUnauthorized(error: unknown) {
  if (typeof error === 'object' && error !== null && 'status' in error) return error.status === 401;
  const parsed = ApiErrorSchema.safeParse(error);
  return parsed.success && parsed.data.error.code === 'unauthorized';
}

function readTogether<First, Second>(first: Promise<First>, second: Promise<Second>, onError: (error: unknown) => void) {
  // Cada respuesta puede indicar que venció la sesión, aunque la otra falle primero.
  void first.catch(onError);
  void second.catch(onError);
  return Promise.all([first, second]);
}

export function EventDetail({ eventId, fixedLoginEnabled = false }: { eventId: string; fixedLoginEnabled?: boolean }) {
  const { push } = useRouter();
  const { status, user, setUser } = useSession();
  const { setActiveReservation } = useDemoMode();
  const userId = user?.id;
  const next = `/events/${encodeURIComponent(encodeURIComponent(eventId))}`;
  const [event, setEvent] = useState<EventSummary | null>(null);
  const [plan, setPlan] = useState<PlanState>({ map: null, selected: [], hold: null, expired: false });
  const [checkedUser, setCheckedUser] = useState<string>();
  const [loadError, setLoadError] = useState(false);
  const [holdLoadError, setHoldLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState(false);
  const [actionError, setActionError] = useState<{ message: string; paymentReservationId?: string }>();
  const [limit, setLimit] = useState(false);
  const [timerVersion, setTimerVersion] = useState(0);
  const revision = useRef(0);
  const working = useRef(false);
  const redirected = useRef(false);
  const main = useRef<HTMLElement>(null);
  const summary = useRef<HTMLDivElement>(null);

  const redirectIfUnauthorized = useCallback((error: unknown) => {
    if (!isUnauthorized(error)) return false;
    if (!redirected.current) {
      redirected.current = true;
      push(`/login?motivo=sesion&next=${next}`);
    }
    return true;
  }, [next, push]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoadError(false);
      try {
        const [details, map] = await readTogether(fetchEvent(eventId), fetchSeatMap(eventId), (error) => {
          if (!cancelled) redirectIfUnauthorized(error);
        });
        if (cancelled) return;
        setEvent(details);
        setPlan((current) => applyMap(current, map));
      } catch (error) {
        if (!cancelled && !redirectIfUnauthorized(error)) setLoadError(true);
      }
    }

    void load();
    return () => { cancelled = true; };
  }, [eventId, loadAttempt, redirectIfUnauthorized]);

  useEffect(() => {
    if (!userId) {
      setCheckedUser(undefined);
      setHoldLoadError(false);
      setPlan((current) => current.hold ? { ...current, hold: null, notice: undefined } : current);
      return;
    }
    if (working.current || checkedUser === userId) return;

    let cancelled = false;
    const version = revision.current;

    async function restore() {
      setHoldLoadError(false);
      try {
        const hold = await fetchActiveHold(eventId);
        if (cancelled || version !== revision.current) return;
        setPlan((current) => applyHold(current, hold));
        setCheckedUser(userId);
      } catch (error) {
        if (!cancelled && version === revision.current && !redirectIfUnauthorized(error)) setHoldLoadError(true);
      }
    }

    void restore();
    return () => { cancelled = true; };
  }, [checkedUser, eventId, loadAttempt, redirectIfUnauthorized, userId]);

  const ready = Boolean(event && plan.map && status === 'ready' && checkedUser === userId && !loadError && !holdLoadError);

  const { failures } = usePolling(async () => {
    if (working.current || redirected.current) return;
    const version = revision.current;
    try {
      const [map, hold] = await readTogether(
        fetchSeatMap(eventId), userId ? fetchActiveHold(eventId) : Promise.resolve(null),
        (error) => { if (version === revision.current) redirectIfUnauthorized(error); },
      );
      if (version !== revision.current) return;
      setPlan((current) => {
        const updated = userId ? applyHold(current, hold) : current;
        return applyMap(updated, map);
      });
    } catch (error) {
      if (version === revision.current && !redirectIfUnauthorized(error)) throw error;
    }
  }, { intervalMs: 2_000, enabled: ready });

  useEffect(() => {
    const panel = summary.current;
    const container = main.current;
    if (!ready || !panel || !container || typeof ResizeObserver === 'undefined') return;

    function measure() {
      container?.style.setProperty('--purchase-height', `${panel?.offsetHeight}px`);
    }

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [ready]);

  const hold = userId ? plan.hold : null;
  const soldOut = Boolean(plan.map && !plan.map.seats.some(({ status }) => status === 'available') && !hold);
  const locked = busy || Boolean(hold) || plan.expired || soldOut;
  const activeReservation = hold?.status === 'HELD' || hold?.status === 'PAYMENT_PENDING' ? hold : null;

  // La consola demo necesita saber qué reserva puede vencer.
  useEffect(() => { setActiveReservation(activeReservation); }, [activeReservation, setActiveReservation]);
  useEffect(() => () => setActiveReservation(null), [setActiveReservation]);

  function toggle(seatId: string) {
    if (locked || working.current) return;
    const removing = plan.selected.includes(seatId);
    if (!removing && plan.selected.length >= MAX_SEATS_PER_HOLD) {
      setLimit(true);
      return;
    }
    setLimit(false);
    setActionError(undefined);
    setPlan((current) => ({
      ...current,
      selected: removing ? current.selected.filter((seat) => seat !== seatId) : [...current.selected, seatId],
      conflict: undefined,
      notice: undefined,
    }));
  }

  async function refreshMap() {
    const version = revision.current;
    try {
      const map = await fetchSeatMap(eventId);
      if (version === revision.current) setPlan((current) => applyMap(current, map));
    } catch (error) {
      if (version === revision.current) redirectIfUnauthorized(error);
    }
  }

  async function perform(action: () => Promise<void>, fallback: string, paymentReservationId?: string) {
    if (working.current || redirected.current) return;
    working.current = true;
    revision.current += 1;
    setBusy(true);
    setPaying(Boolean(paymentReservationId));
    setActionError(undefined);
    try {
      await action();
    } catch (error) {
      if (redirectIfUnauthorized(error)) return;
      const parsed = ApiErrorSchema.safeParse(error);
      const seconds = parsed.success ? parsed.data.error.retryAfterSeconds : undefined;
      const code = parsed.success ? parsed.data.error.code : undefined;
      let message = fallback;
      if (code === 'guest_limit_reached' || code === 'ip_seat_limit') message = ERROR_CODES[code].message;
      else if (seconds !== undefined) message = `Demasiados intentos. Prueba de nuevo en ${seconds} s`;
      else if (paymentReservationId && error instanceof TypeError) message = 'Sin conexión.';
      setActionError({ message, paymentReservationId });
    } finally {
      working.current = false;
      setBusy(false);
      setPaying(false);
    }
  }

  function retain() {
    if (locked || !plan.selected.length) return;
    void perform(async () => {
      setLimit(false);
      if (!userId) {
        const guest = await enterAsGuest();
        setCheckedUser(guest.id);
        setUser(guest);
      }

      try {
        const hold = await createHold(eventId, plan.selected);
        setPlan((current) => ({ ...current, hold, selected: [], notice: undefined, conflict: undefined }));
      } catch (error) {
        const parsed = ApiErrorSchema.safeParse(error);
        const details = parsed.success ? parsed.data.error : null;
        if (details?.code === 'seats_unavailable') {
          setPlan((current) => details.seats?.length ? removeUnavailable(current, details.seats) : {
            ...current, conflict: 'Esos asientos ya no están disponibles.',
          });
          await refreshMap();
          return;
        }
        if (details?.code === 'active_hold_exists') {
          const hold = await fetchActiveHold(eventId);
          if (hold) {
            setPlan((current) => applyHold(current, hold));
            return;
          }
          await refreshMap();
        }
        throw error;
      }
    }, 'No pudimos retener los asientos. Prueba de nuevo.');
  }

  function release() {
    if (hold?.status !== 'HELD') return;
    void perform(async () => {
      await releaseHold(hold.id);
      setPlan((current) => ({ ...current, hold: null, selected: [], notice: 'Soltaste tus asientos' }));
      await refreshMap();
    }, 'No pudimos soltar los asientos. Prueba de nuevo.');
  }

  function pay() {
    if (hold?.status !== 'HELD') return;
    const id = hold.id;
    void perform(async () => {
      try {
        await payReservation(id, getPaymentKey(id));
      } catch (error) {
        const parsed = ApiErrorSchema.safeParse(error);
        const httpStatus = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
        const code = parsed.success ? parsed.data.error.code : undefined;
        if (httpStatus === ERROR_CODES.reservation_expired.status && code === 'reservation_expired') {
          setPlan((current) => applyHold(current, null));
          await refreshMap();
          return;
        }
        if (httpStatus !== ERROR_CODES.payment_already_started.status || code !== 'payment_already_started') throw error;
      }
      redirected.current = true;
      push(`/reservations/${encodeURIComponent(id)}`);
    }, 'No pudimos iniciar el pago. Prueba de nuevo.', id);
  }

  function confirmExpiry() {
    if (!hold || working.current || redirected.current) return;
    const version = ++revision.current;
    void fetchActiveHold(eventId).then((active) => {
      if (revision.current !== version) return;
      if (active?.id === hold.id && active.status === 'HELD' && active.secondsLeft > 0) {
        setPlan((current) => ({ ...current, hold: active }));
        setTimerVersion((current) => current + 1);
      } else {
        setPlan((current) => applyHold(current, active));
        if (!active) void refreshMap();
      }
    }).catch((error: unknown) => {
      if (revision.current === version) redirectIfUnauthorized(error);
    });
  }

  if (loadError || holdLoadError) {
    return (
      <main className={styles.main}>
        <InlineError message="No pudimos cargar el plano de asientos." onRetry={() => setLoadAttempt((attempt) => attempt + 1)} />
      </main>
    );
  }

  if (!ready || !event || !plan.map) {
    return <main className={styles.main} aria-busy="true" aria-label="Cargando plano de asientos"><Skeleton variant="featured" /></main>;
  }

  const { map, selected, expired, notice, conflict } = plan;
  const summaryProps = {
    seats: hold?.seats ?? map.seats.filter(({ seatId }) => selected.includes(seatId)),
    priceClp: event.priceClp,
    busy,
    onPrimary: retain,
    onRelease: release,
    notice,
    error: limit ? 'Máximo 6 asientos por compra' : conflict,
  };

  return (
    <main className={styles.main} ref={main}>
      <header className={styles.header}>
        <time className={styles.date} dateTime={event.startsAt}>{formatEventDate(event.startsAt)}</time>
        <h1 className={styles.title}>{event.name}</h1>
        <p>{event.venue.name}, {event.venue.city}</p>
      </header>
      <div className={styles.layout}>
        <section className={styles.plan} aria-label="Asientos del evento">
          <p className={styles.notice} aria-live="polite">{soldOut && 'Este evento está agotado'}</p>
          <p className={styles.notice} aria-live="polite">{failures >= 2 && 'Sin conexión. Reintentando…'}</p>
          <SeatMap map={map} selected={selected} mine={hold?.seats.map(({ seatId }) => seatId) ?? []} locked={locked} onToggle={toggle} />
        </section>
        <div className={styles.purchase} ref={summary}>
          {actionError && (!actionError.paymentReservationId || (hold?.status === 'HELD' && hold.id === actionError.paymentReservationId)) && (
            <InlineError message={actionError.message} onRetry={actionError.paymentReservationId ? pay : undefined} />
          )}
          {expired ? (
            <section className={styles.expired} aria-label="Resumen de compra">
              <HoldTimer secondsLeft={0} onExpire={ignoreExpiry} />
              <button className={styles.chooseAgain} type="button" onClick={() => {
                setPlan((current) => ({ ...current, expired: false }));
                setActionError(undefined);
              }}>Elegir de nuevo</button>
            </section>
          ) : hold?.status === 'PAYMENT_PENDING' ? (
            <section className={styles.paymentPending}>
              <p aria-live="polite">Tienes un pago en curso</p>
              <Link className={styles.paymentLink} href={`/reservations/${encodeURIComponent(hold.id)}`}>Ver estado del pago</Link>
            </section>
          ) : hold ? (
            <PurchaseSummary key={`${hold.id}-${timerVersion}`} {...summaryProps} mode="held" paying={paying} onPrimary={pay} secondsLeft={hold.secondsLeft} onExpire={confirmExpiry} />
          ) : (
            <PurchaseSummary {...summaryProps} mode={userId ? 'choosing' : 'anonymous'} />
          )}
          {!userId && fixedLoginEnabled && (
            <Link className={styles.login} href={`/login?next=${next}`}>Entrar con usuario</Link>
          )}
        </div>
      </div>
    </main>
  );
}

function ignoreExpiry() {}
