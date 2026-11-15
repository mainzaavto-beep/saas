import PurchaseItemsPage from './PurchaseItemsPage';

export const dynamic = 'force-dynamic';

export default async function Page({ params }) {
  return <PurchaseItemsPage cabinetId={Number(params.id)} />;
}
