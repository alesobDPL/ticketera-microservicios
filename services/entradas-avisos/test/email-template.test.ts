import { EmailPreviewSchema } from '@ticketera/contracts';
import { buildTicketEmail } from '../src/notifications/email-template';

const input = {
  buyerName: 'Ana',
  event: { name: '<script>', startsAt: '2026-07-06T01:30:00Z' },
  tickets: [
    { seatLabel: 'F7', code: 'TK-00000001', cid: 'ticket-1' },
    { seatLabel: 'F8', code: 'TK-00000002', cid: 'ticket-2' },
  ],
  reservationId: 'abcdef12-0000-4000-8000-000000000001',
};

describe('correo de entrega de entradas', () => {
  it('incluye asunto, fecha en Chile, código de compra y una línea por asiento', () => {
    const { subject, text, html } = buildTicketEmail(input);

    expect(subject).toBe('Tus entradas para <script>');
    expect(text).toContain('<script>');
    expect(text).toContain('5 de julio de 2026');
    expect(text).toContain('21:30');
    expect(text).toContain('abcdef12');
    expect(text.split('\n').filter((line) => line.startsWith('Asiento '))).toEqual([
      'Asiento F7 · TK-00000001',
      'Asiento F8 · TK-00000002',
    ]);
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('src="cid:ticket-1"');
    expect(html).toContain('src="cid:ticket-2"');
    expect(html).not.toContain('data:image/');

    expect(EmailPreviewSchema.safeParse({
      reservationId: input.reservationId,
      to: 'ana@demo.local',
      subject,
      text,
      status: 'PENDING',
      sentAt: null,
    }).success).toBe(true);
  });

  it('escapa todos los campos dinámicos del HTML, incluidos los atributos cid', () => {
    const special = `<>&"'`;
    const escaped = '&lt;&gt;&amp;&quot;&#39;';
    const { html } = buildTicketEmail({
      buyerName: `comprador${special}`,
      event: { ...input.event, name: `evento${special}` },
      tickets: [{ seatLabel: `asiento${special}`, code: `codigo${special}`, cid: `qr${special}` }],
      reservationId: `${special}123-resto`,
    });

    for (const label of ['comprador', 'evento', 'asiento', 'codigo']) {
      expect(html).toContain(`${label}${escaped}`);
      expect(html).not.toContain(`${label}${special}`);
    }
    expect(html).toContain(`src="cid:qr${escaped}"`);
    expect(html).toContain(`${escaped}123`);
    expect(html).not.toContain(special);
  });
});
