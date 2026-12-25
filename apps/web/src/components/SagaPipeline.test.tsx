import { render, screen, within } from '@testing-library/react';
import type { SagaStepView } from '../lib/saga';
import { SagaPipeline } from './SagaPipeline';

const idle: SagaStepView[] = [
  { step: 'reservas', status: 'idle', detail: null },
  { step: 'pagos', status: 'idle', detail: null },
  { step: 'entradas', status: 'idle', detail: null },
  { step: 'avisos', status: 'idle', detail: null },
];

function items() {
  return within(screen.getByRole('list', { name: 'Saga' })).getAllByRole('listitem');
}

it('muestra los cuatro pasos en una lista ordenada, con ícono y "En espera"', () => {
  render(<SagaPipeline steps={idle} />);
  expect(screen.getByRole('list', { name: 'Saga' }).tagName).toBe('OL');
  expect(items()).toHaveLength(4);
  ['Reservas', 'Pagos', 'Entradas', 'Avisos'].forEach((label, index) => {
    const item = items()[index] as HTMLElement;
    expect(within(item).getByText(label)).toBeVisible();
    expect(within(item).getByText('En espera')).toBeVisible();
    expect(item.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });
});

it.each([
  ['started', 'En curso'],
  ['ok', 'Listo'],
  ['retry', 'Reintentando'],
  ['failed', 'Falló'],
] as const)('dice el estado %s con el texto "%s" y muestra su detail', (status, text) => {
  render(<SagaPipeline steps={idle.map((view) => (view.step === 'pagos' ? { ...view, status, detail: 'Cobro 1 de 3' } : view))} />);
  const item = items()[1] as HTMLElement;
  expect(within(item).getByText(text)).toBeVisible();
  expect(within(item).getByText('Cobro 1 de 3')).toBeVisible();
  expect(item.querySelector('svg')).toBeInTheDocument();
});

it('tras un failed en reservas, los pasos sin trazas dicen "No se ejecuta"', () => {
  render(<SagaPipeline steps={idle.map((view) => (view.step === 'reservas' ? { ...view, status: 'failed', detail: 'Sin asientos' } : view))} />);
  expect(within(items()[0] as HTMLElement).getByText('Falló')).toBeVisible();
  expect(screen.getAllByText('No se ejecuta')).toHaveLength(3);
  expect(screen.queryByText('En espera')).not.toBeInTheDocument();
});

it('un failed en otro paso no marca los siguientes como "No se ejecuta"', () => {
  render(<SagaPipeline steps={idle.map((view) => (view.step === 'pagos' ? { ...view, status: 'failed' } : view))} />);
  expect(screen.queryByText('No se ejecuta')).not.toBeInTheDocument();
});

it('muestra un detail con etiquetas como texto literal', () => {
  const { container } = render(
    <SagaPipeline steps={idle.map((view) => (view.step === 'avisos' ? { ...view, status: 'ok', detail: '<b>hola</b>' } : view))} />,
  );
  expect(screen.getByText('<b>hola</b>')).toBeVisible();
  expect(container.querySelector('b')).not.toBeInTheDocument();
});
