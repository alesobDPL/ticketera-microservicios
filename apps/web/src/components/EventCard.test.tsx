import { render, screen } from '@testing-library/react';
import { seedEvents } from '../lib/events.fixture';
import { EventCard } from './EventCard';

it('muestra la fecha, el nombre, el recinto y el precio final', () => {
  render(<EventCard event={seedEvents[0]} variant="featured" />);

  expect(screen.getByRole('heading', { name: 'Gala de Verano' })).toBeInTheDocument();
  expect(screen.getByText('Sáb 22 ene · 20:00')).toBeInTheDocument();
  expect(screen.getByText('Teatro Central, Santiago')).toBeInTheDocument();
  expect(screen.getByText('$18.000')).toBeInTheDocument();
  expect(screen.queryByText(/Disponible|Quedan pocos|Agotado/)).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: /Gala de Verano/ })).toHaveAttribute(
    'href', `/events/${seedEvents[0].id}`,
  );
});
