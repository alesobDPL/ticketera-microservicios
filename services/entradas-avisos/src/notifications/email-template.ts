function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildTicketEmail(input: {
  buyerName: string;
  event: { name: string; startsAt: string };
  tickets: Array<{ seatLabel: string; code: string; cid: string }>;
  reservationId: string;
}): { subject: string; text: string; html: string } {
  const { buyerName, event, tickets, reservationId } = input;
  const date = new Intl.DateTimeFormat('es-CL', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'America/Santiago',
    hour12: false,
  }).format(new Date(event.startsAt));
  const purchaseCode = reservationId.slice(0, 8);
  const subject = `Tus entradas para ${event.name}`;
  const text = [
    `Hola ${buyerName},`,
    '',
    subject,
    `Fecha: ${date}`,
    `Código de compra: ${purchaseCode}`,
    '',
    ...tickets.map(({ seatLabel, code }) => `Asiento ${seatLabel} · ${code}`),
  ].join('\n');

  const items = tickets.map(({ seatLabel, code, cid }) => (
    `<li>Asiento ${escapeHtml(seatLabel)} · ${escapeHtml(code)}<br>` +
    `<img src="cid:${escapeHtml(cid)}" alt="Código QR de la entrada"></li>`
  ));
  const html = [
    '<html lang="es-CL"><body>',
    `<p>Hola ${escapeHtml(buyerName)},</p>`,
    `<h1>${escapeHtml(subject)}</h1>`,
    `<p>Fecha: ${escapeHtml(date)}</p>`,
    `<p>Código de compra: ${escapeHtml(purchaseCode)}</p>`,
    '<ul>',
    ...items,
    '</ul>',
    '</body></html>',
  ].join('\n');

  return { subject, text, html };
}
