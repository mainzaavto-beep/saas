import SuppliersPage from './SuppliersPage';

export const dynamic = 'force-dynamic';

export default async function Page({ params }) {
  return <SuppliersPage cabinetId={Number(params.id)} />;
}
