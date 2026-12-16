import { render, screen } from '@testing-library/react';
import { AvailabilityChip } from './AvailabilityChip';

it.each([
  ['available', 'Disponible'],
  ['few_left', 'Quedan pocos'],
  ['sold_out', 'Agotado'],
] as const)('muestra la etiqueta de %s', (availability, label) => {
  render(<AvailabilityChip availability={availability} />);

  expect(screen.getByText(label)).toBeInTheDocument();
});

it('omite el chip cuando la disponibilidad es nula', () => {
  const { container } = render(<AvailabilityChip availability={null} />);

  expect(container).toBeEmptyDOMElement();
});
