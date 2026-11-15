import SupplierArticlesPage from './SupplierArticlesPage';

export const dynamic = 'force-dynamic';

export default async function Page({ params }) {
  return <SupplierArticlesPage cabinetId={Number(params.id)} />;
}
