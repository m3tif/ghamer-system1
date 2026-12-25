import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireSession } from "@/lib/auth";
import { taskAssignees, taskList } from "@/server/data";
import { Card, Empty, PageHeader } from "@/components/ui";
import { TaskForm } from "@/components/task-form";
import { TaskTable } from "@/components/task-table";

export const metadata = { title: "تاسك فردي" };
export const dynamic = "force-dynamic";

/** Individual tasks (no client): pick the employee, write the task, follow it below. */
export default async function SoloTasks({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  const s = await requireSession();
  if (!can(s, "tasks.manage") || !["super_admin", "operations_manager", "account_manager"].includes(s.role)) notFound();
  const [all, people] = await Promise.all([taskList(s.userId, "all"), taskAssignees(s.userId, true)]);
  const solo = all.filter((t) => !t.ops_id);
  const f = (await searchParams).f ?? "open";
  const filters: [string, string, (t: (typeof solo)[number]) => boolean][] = [
    ["open", "المفتوح", (t) => !["approved", "cancelled"].includes(t.status)], ["review", "مستني مراجعة", (t) => t.status === "submitted"],
    ["late", "متأخر", (t) => t.late], ["done", "خلص", (t) => t.status === "approved"], ["cancelled", "اتلغى", (t) => t.status === "cancelled"]];
  const cur = filters.find((x) => x[0] === f) ?? filters[0];
  const rows = solo.filter(cur[2]);
  return (
    <>
      <PageHeader title="تاسك فردي" sub="تاسك من غير عميل: اختار الموظف واكتبله المطلوب، وهيوصله إشعار." />
      <div className="space-y-6">
        <Card title="تاسك جديد"><TaskForm opsId={null} assignees={people} services={[]} /></Card>
        <section>
          <div className="mb-4 flex flex-wrap gap-2">
            {filters.map(([k, label, fn]) => (
              <Link key={k} href={`/solo-tasks?f=${k}`} scroll={false} className={`rounded-md px-3 py-1.5 text-sm font-medium ${k === cur[0] ? "bg-burgundy-600 text-white" : "border border-line bg-white hover:bg-cream"}`}>{label} ({solo.filter(fn).length})</Link>))}
          </div>
          {rows.length === 0 ? <Empty title="مفيش تاسكات فردية هنا" /> : <TaskTable rows={rows} showClient={false} />}
        </section>
      </div>
    </>
  );
}
