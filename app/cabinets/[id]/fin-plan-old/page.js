// ВРЕМЕННО (16.11.2026): прежний вид «Плана продаж» для сравнения. Удалить вместе с OldPlanPage.jsx и пунктом меню.
import PlanPage from './OldPlanPage';
export const dynamic = 'force-dynamic';
export default async function Page({ params }) {
  return <PlanPage cabinetId={Number(params.id)} />;
}
