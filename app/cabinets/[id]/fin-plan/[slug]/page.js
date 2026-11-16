// «План продаж»: /fin-plan/2026-11 — месячный план, /fin-plan/2026-Q4 — квартал (lib/salesPlanNav.js).
import { notFound } from 'next/navigation';
import { PlanMonthPage, PlanQuarterPage } from '../PlanPage';
import { parsePlanSlug } from '@/lib/salesPlanNav.js';
export const dynamic = 'force-dynamic';
export default async function Page({ params, searchParams }) {
  const slug = parsePlanSlug(params.slug);
  if (!slug) notFound();
  const props = { cabinetId: Number(params.id), period: slug.period, initialPlatform: searchParams?.platform };
  return slug.kind === 'month' ? <PlanMonthPage {...props} /> : <PlanQuarterPage {...props} />;
}
