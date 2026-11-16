import MoneySchedulePage from './MoneySchedulePage';

export const dynamic = 'force-dynamic';

export default async function Page({ params }) {
  return <MoneySchedulePage cabinetId={Number(params.id)} />;
}
