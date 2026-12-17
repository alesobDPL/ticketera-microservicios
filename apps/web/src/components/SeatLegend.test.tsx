import { render, screen } from '@testing-library/react';
import { SeatLegend } from './SeatLegend';

it.each([
  ['available', 'Disponible'],
  ['selected', 'Tu selección'],
  ['held', 'Retenido por otra persona'],
  ['sold', 'Vendido'],
  ['mine', 'Tu retención'],
] as const)('muestra una muestra visual y texto para %s', (view, label) => {
  render(<SeatLegend />);

  const item = screen.getByText(label).closest('li');
  expect(item).toBeVisible();
  const sample = item?.querySelector(`[data-view="${view}"]`);
  expect(sample).toHaveAttribute('aria-hidden', 'true');
  expect(sample?.querySelector('svg')).toBeInTheDocument();
});
