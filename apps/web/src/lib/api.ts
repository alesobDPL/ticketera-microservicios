import { EventListResponseSchema, type EventSummary } from '@ticketera/contracts';

export async function fetchEvents(signal?: AbortSignal): Promise<EventSummary[]> {
  const response = await fetch('/api/events', { signal, cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`No pudimos cargar los eventos. HTTP ${response.status}`);
  }

  const { events } = EventListResponseSchema.parse(await response.json());
  return events;
}
