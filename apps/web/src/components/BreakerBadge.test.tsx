import { render, screen } from '@testing-library/react';
import { BreakerBadge } from './BreakerBadge';

const OPEN_NOTE = 'Protege la pasarela: por unos 15 s rechaza pagos al instante. '
  + 'Las fallas de la demo tienen su propio circuito y no frenan las compras normales.';

it.each([
  ['closed', 'Circuito cerrado'],
  ['open', 'Circuito abierto'],
  ['half_open', 'Circuito semiabierto'],
] as const)('dice el estado %s con texto e ícono, e identifica la réplica', (breaker, text) => {
  const { container } = render(<BreakerBadge breaker={breaker} instanceId="abcdef123456" />);
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.getByText('pagos abcdef')).toBeVisible();
  expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  if (breaker === 'open') expect(screen.getByText(OPEN_NOTE)).toBeVisible();
  else expect(screen.queryByText(OPEN_NOTE)).not.toBeInTheDocument();
});

it('sin instanceId rotula solo "pagos"', () => {
  render(<BreakerBadge breaker="closed" instanceId={null} />);
  expect(screen.getByText('pagos')).toBeVisible();
});
