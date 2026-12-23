import { render, screen } from '@testing-library/react';
import type { EmailPreview as EmailPreviewData } from '@ticketera/contracts';
import { EmailPreview } from './EmailPreview';

const email: EmailPreviewData = {
  reservationId: '295f1909-ca74-465d-8b8a-46652df88164',
  to: 'persona@example.com',
  subject: 'Tus entradas',
  text: 'Hola <b>Ana</b>,\nAdjunto tus entradas.',
  status: 'SENT',
  sentAt: '2027-01-01T00:05:00Z',
};

it('muestra "Enviando…" sin otros datos cuando aún no hay un correo registrado', () => {
  render(<EmailPreview email={null} />);

  expect(screen.getByText('Enviando…')).toBeVisible();
  expect(screen.queryByText('Para')).not.toBeInTheDocument();
});

it('muestra para, asunto y el texto plano sin interpretar etiquetas HTML', () => {
  render(<EmailPreview email={email} />);

  expect(screen.getByText('Para')).toBeVisible();
  expect(screen.getByText(email.to)).toBeVisible();
  expect(screen.getByText('Asunto')).toBeVisible();
  expect(screen.getByText(email.subject)).toBeVisible();
  expect(screen.getByText(/Hola <b>Ana<\/b>,/)).toBeVisible();
  expect(document.querySelector('b')).not.toBeInTheDocument();
});

it('agrega "Enviando…" junto con los datos mientras el correo sigue pendiente', () => {
  render(<EmailPreview email={{ ...email, status: 'PENDING', sentAt: null }} />);

  expect(screen.getByText('Para')).toBeVisible();
  expect(screen.getByText('Enviando…')).toBeVisible();
});

it('muestra el aviso de error junto con los datos cuando el envío falló, sin el cuerpo', () => {
  render(<EmailPreview email={{ ...email, status: 'FAILED', sentAt: null }} />);

  expect(screen.getByText('Para')).toBeVisible();
  expect(screen.getByText('No pudimos enviar el correo; tus entradas siguen aquí')).toBeVisible();
  expect(screen.queryByText(/Hola <b>Ana<\/b>,/)).not.toBeInTheDocument();
});
