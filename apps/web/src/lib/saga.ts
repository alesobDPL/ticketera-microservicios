import type { DemoTrace, TraceStatus, TraceStep } from '@ticketera/contracts';

export type SagaStepView = {
  step: TraceStep;
  status: 'idle' | TraceStatus;
  detail: string | null;
};

const STEP_ORDER: TraceStep[] = ['reservas', 'pagos', 'entradas', 'avisos'];

function latestOf(traces: DemoTrace[]): DemoTrace {
  return traces.reduce((latest, trace) => (
    new Date(trace.occurredAt).getTime() >= new Date(latest.occurredAt).getTime() ? trace : latest
  ));
}

export function buildSaga(traces: DemoTrace[]): { correlationId: string | null; steps: SagaStepView[] } {
  const correlationId = traces.length > 0 ? latestOf(traces).correlationId : null;

  const purchaseTraces = traces.filter((trace) => trace.correlationId === correlationId);

  const steps = STEP_ORDER.map((step): SagaStepView => {
    const stepTraces = purchaseTraces.filter((trace) => trace.step === step);
    if (stepTraces.length === 0) return { step, status: 'idle', detail: null };
    const latest = latestOf(stepTraces);
    return { step, status: latest.status, detail: latest.detail };
  });

  return { correlationId, steps };
}

export function currentPaymentStep(traces: DemoTrace[], reservationId: string): string | null {
  const relevant = traces.filter((trace) => trace.step === 'pagos' && trace.reservationId === reservationId);
  if (relevant.length === 0) return null;
  return latestOf(relevant).detail;
}
