import { EventDetail } from '../../../components/EventDetail';

export default async function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <EventDetail eventId={id} fixedLoginEnabled={process.env.FIXED_LOGIN_ENABLED === 'true'} />;
}
