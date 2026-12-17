-- 1. Cada asiento pertenece como máximo a una reserva activa de su evento.
SELECT 'asiento_con_reservas_activas_duplicadas', r.event_id, rs.seat_id, count(*)
FROM reservation_seats AS rs
JOIN reservations AS r ON r.id = rs.reservation_id
WHERE r.status IN ('HELD', 'PAYMENT_PENDING', 'CONFIRMED')
GROUP BY r.event_id, rs.seat_id
HAVING count(*) > 1;

-- 2. El asiento de una reserva activa existe, está en el estado esperado y apunta a ella.
SELECT 'asiento_no_coincide_con_reserva', r.event_id, rs.seat_id, r.id
FROM reservation_seats AS rs
JOIN reservations AS r ON r.id = rs.reservation_id
LEFT JOIN event_seats AS es ON es.event_id = r.event_id AND es.seat_id = rs.seat_id
WHERE r.status IN ('HELD', 'PAYMENT_PENDING', 'CONFIRMED')
  AND (
    rs.event_id IS DISTINCT FROM r.event_id
    OR es.reservation_id IS DISTINCT FROM r.id
    OR es.status IS DISTINCT FROM CASE WHEN r.status = 'CONFIRMED' THEN 'sold' ELSE 'held' END
  );

-- 3. Cada asiento retenido apunta a una reserva que aún retiene asientos del evento.
SELECT 'asiento_sin_reserva_activa', es.event_id, es.seat_id, es.reservation_id
FROM event_seats AS es
LEFT JOIN reservations AS r ON r.id = es.reservation_id AND r.event_id = es.event_id
WHERE es.status = 'held' AND (r.id IS NULL OR r.status NOT IN ('HELD', 'PAYMENT_PENDING'));

-- 4. Cada asiento vendido con reserva apunta a una reserva confirmada del mismo evento.
SELECT 'asiento_vendido_sin_reserva_confirmada', es.event_id, es.seat_id, es.reservation_id
FROM event_seats AS es
LEFT JOIN reservations AS r ON r.id = es.reservation_id
WHERE es.status = 'sold' AND es.reservation_id IS NOT NULL
  AND (r.status IS DISTINCT FROM 'CONFIRMED' OR r.event_id IS DISTINCT FROM es.event_id);
