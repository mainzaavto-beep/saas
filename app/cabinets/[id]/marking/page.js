import MarkingPage from './MarkingPage';

export const dynamic = 'force-dynamic';

export default async function Page({ params }) {
  return <MarkingPage cabinetId={Number(params.id)} />;
}
