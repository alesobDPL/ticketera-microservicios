import type { DemoBreaker, DemoFault } from '@ticketera/contracts';
import type { CircuitBreaker } from './circuit-breaker';

export type CircuitLane = 'normal' | 'demo';
export type CircuitLanes = Record<CircuitLane, CircuitBreaker>;

/** La vía la decide la falla pedida, no la cola por la que llegó el cobro. */
export function laneOf(demoFault: DemoFault): CircuitLane {
  return demoFault === 'none' ? 'normal' : 'demo';
}

/** El latido informa un solo estado: el peor de las dos vías. */
export function worstState(lanes: CircuitLanes): DemoBreaker {
  const states = [lanes.normal.observedState(), lanes.demo.observedState()];
  if (states.includes('open')) return 'open';
  return states.includes('half_open') ? 'half_open' : 'closed';
}
