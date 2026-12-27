// «План заказов на 2027 год» — вторая страница плана заказов: тот же расчёт, спрос «год как 1-й квартал» (scenario=year).
import OrderPlanPage from '../order-plan/OrderPlanPage';

export const dynamic = 'force-dynamic';

export default async function Page({ params }) {
  return <OrderPlanPage cabinetId={Number(params.id)} scenario="year" />;
}
