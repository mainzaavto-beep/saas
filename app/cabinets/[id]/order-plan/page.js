import OrderPlanPage from './OrderPlanPage';

export const dynamic = 'force-dynamic';

export default async function Page({ params }) {
  return <OrderPlanPage cabinetId={Number(params.id)} />;
}
