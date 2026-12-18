import WbDeliveryPage from "./WbDeliveryPage";
export const dynamic = "force-dynamic";
export default async function Page({ params }) {
  return <WbDeliveryPage cabinetId={Number(params.id)} />;
}
