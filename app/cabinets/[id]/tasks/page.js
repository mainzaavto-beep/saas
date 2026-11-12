import TasksPage from "./TasksPage";
export const dynamic = "force-dynamic";
export default async function Page({ params }) {
  return <TasksPage cabinetId={Number(params.id)} />;
}
