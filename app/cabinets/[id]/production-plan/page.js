import ProductionPlanPage from './ProductionPlanPage';

export const dynamic = 'force-dynamic';

export default async function Page({ params }) {
  return <ProductionPlanPage cabinetId={Number(params.id)} />;
}
