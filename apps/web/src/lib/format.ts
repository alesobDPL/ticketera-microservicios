const clp = new Intl.NumberFormat('es-CL', {
  style: 'currency',
  currency: 'CLP',
  useGrouping: true,
});

const eventDate = new Intl.DateTimeFormat('es-CL', {
  timeZone: 'America/Santiago',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function formatClp(amount: number): string {
  return clp.format(amount);
}

export function formatEventDate(iso: string): string {
  const parts = eventDate.formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? '';
  const weekday = part('weekday').replace(/\.$/, '');
  const month = part('month').replace(/\.$/, '');

  return `${weekday.charAt(0).toLocaleUpperCase('es-CL')}${weekday.slice(1)} ${part('day')} ${month} · ${part('hour')}:${part('minute')}`;
}
