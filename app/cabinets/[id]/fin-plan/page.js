// «План продаж → Новый план»: месяцы и кварталы — соседние подразделы слева (lib/salesPlanNav.js).
import { PlanNewPage } from './PlanPage';
export const dynamic = 'force-dynamic';
export default async function Page({ params, searchParams }) {
  return <PlanNewPage cabinetId={Number(params.id)} initialPlatform={searchParams?.platform} />;
}
