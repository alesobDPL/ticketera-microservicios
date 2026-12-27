import type { DemoBreaker, DemoFault } from '@ticketera/contracts';
import {
  laneOf,
  worstState,
  type CircuitLane,
  type CircuitLanes,
} from '../src/charges/circuit-lanes';

it.each<[DemoFault, CircuitLane]>([
  ['none', 'normal'],
  ['slow', 'demo'],
  ['fail', 'demo'],
])('el cobro con demoFault %s va por la vía %s', (demoFault, lane) => {
  expect(laneOf(demoFault)).toBe(lane);
});

const lanes = (normal: DemoBreaker, demo: DemoBreaker) =>
  ({
    normal: { observedState: () => normal },
    demo: { observedState: () => demo },
  }) as unknown as CircuitLanes;

it.each<[DemoBreaker, DemoBreaker, DemoBreaker]>([
  ['open', 'half_open', 'open'],
  ['open', 'closed', 'open'],
  ['half_open', 'closed', 'half_open'],
])('entre %s y %s el peor estado es %s, en ambos órdenes', (a, b, worst) => {
  expect(worstState(lanes(a, b))).toBe(worst);
  expect(worstState(lanes(b, a))).toBe(worst);
});
