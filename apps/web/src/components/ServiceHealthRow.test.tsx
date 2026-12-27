import { render, screen, within } from '@testing-library/react';
import type { DemoServiceStatus } from '@ticketera/contracts';
import { ServiceHealthRow } from './ServiceHealthRow';

function service(
  name: DemoServiceStatus['service'],
  health: DemoServiceStatus['health'] = 'up',
  instanceId: string | null = `${name}-1`,
): DemoServiceStatus {
  return { service: name, instanceId, health, breaker: null, queueDepth: null };
}

const all: DemoServiceStatus[] = [
  service('pasarela-simulada', 'unknown', null),
  service('entradas-avisos', 'down'),
  service('pagos', 'degraded', 'bbbbbb222222'),
  service('pagos', 'up', 'aaaaaa111111'),
  service('reservas'),
  service('eventos'),
  service('gateway'),
];

function rows() {
  return within(screen.getByRole('list', { name: 'Servicios' })).getAllByRole('listitem').map((item) => item.textContent);
}

it('muestra los servicios en orden, pagos uno por réplica y rabbitmq con su cola', () => {
  render(<ServiceHealthRow services={all} rabbitmq={{ health: 'up', queueDepth: 3 }} />);
  expect(rows()).toEqual([
    'gatewayActivo',
    'eventosActivo',
    'reservasActivo',
    'pagos aaaaaaActivo',
    'pagos bbbbbbCon problemas',
    'entradas-avisosCaído',
    'pasarelaSin datos',
    'rabbitmqActivo3 en cola',
  ]);
  expect(screen.queryByText('pasarela-simulada')).not.toBeInTheDocument();
});

it('acompaña cada estado con un ícono decorativo', () => {
  render(<ServiceHealthRow services={all} rabbitmq={{ health: 'down', queueDepth: null }} />);
  const items = within(screen.getByRole('list', { name: 'Servicios' })).getAllByRole('listitem');
  items.forEach((item) => expect(item.querySelector('svg')).toHaveAttribute('aria-hidden', 'true'));
  expect(items.at(-1)).toHaveTextContent('rabbitmqCaído');
  expect(screen.queryByText(/en cola/)).not.toBeInTheDocument();
});

it('dice "Sin datos" para los servicios que no llegan, incluido pagos', () => {
  render(<ServiceHealthRow services={[]} rabbitmq={{ health: 'down', queueDepth: 0 }} />);
  expect(rows()).toEqual([
    'gatewaySin datos',
    'eventosSin datos',
    'reservasSin datos',
    'pagosSin datos',
    'entradas-avisosSin datos',
    'pasarelaSin datos',
    'rabbitmqCaído0 en cola',
  ]);
});

it('con una instancia vieja y una viva del mismo servicio muestra una sola fila con la viva', () => {
  render(
    <ServiceHealthRow
      services={[service('reservas', 'down', 'vieja1'), service('reservas', 'up', 'nueva1')]}
      rabbitmq={{ health: 'up', queueDepth: null }}
    />,
  );
  expect(rows().filter((row) => row?.startsWith('reservas'))).toEqual(['reservasActivo']);
});
