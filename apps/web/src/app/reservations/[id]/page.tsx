import { PaymentPage } from '../../../components/PaymentPage';

export default async function ReservationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PaymentPage key={id} reservationId={id} />;
}
