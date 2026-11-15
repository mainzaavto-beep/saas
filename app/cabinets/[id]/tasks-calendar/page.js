import TasksCalendarPage from "./TasksCalendarPage";
export const dynamic = "force-dynamic";
export default async function Page({ params }) {
  return <TasksCalendarPage cabinetId={Number(params.id)} />;
}
