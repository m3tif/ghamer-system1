import Link from "next/link";
import { can, requirePerm, requireSession } from "@/lib/auth";
import { employeeList, perfTarget } from "@/server/data";
import { Card, Empty, PageHeader, Progress, Table, td } from "@/components/ui";
import { ActionForm, Field } from "@/components/forms";
import { TargetEmployeePicker } from "@/components/target-picker";
import { DeleteTarget } from "@/components/delete-target";
import { setTargetAction } from "@/server/actions";
import { fmtNum } from "@/lib/format";

export const metadata = { title: "التارجت" };
export const dynamic = "force-dynamic";

function fmtDay(v: string | null) {
  return v == null ? null : new Intl.DateTimeFormat("ar-EG", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${v}T00:00:00Z`));
}

export default async function Targets() {
  const s = await requireSession(); await requirePerm(s, "targets.view");
  const emps: any[] = (await employeeList(s.userId)).filter((e) => e.is_active && ["tele_sales", "sales_rep"].includes(e.role_code));
  const rows = await Promise.all(emps.map(async (e) => {
    const pt = await perfTarget(s.userId, e.id);
    return { e, metricLabel: e.role_code === "sales_rep" ? "عقود مغلقة" : "عملاء محوّلون للسيلز",
      done: Number(pt.done), target: pt.goal == null ? null : Number(pt.goal), starts: pt.starts_on, ends: pt.ends_on };
  }));
  const editable = can(s, "targets.edit");
  // sensible default range: first of this month → end of this month
  const now = new Date();
  const firstOfMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const lastOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const endOfMonth = `${lastOfMonth.getFullYear()}-${String(lastOfMonth.getMonth() + 1).padStart(2, "0")}-${String(lastOfMonth.getDate()).padStart(2, "0")}`;
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title="التارجت" sub="لكل موظف تارجت بمدة تحددها: التيلي سيلز على عدد العملاء اللي يحوّلهم للسيلز، والسيلز على عدد العقود اللي يقفلها." />
        <Link href={`/targets/handoffs/all?from=${firstOfMonth}&to=${endOfMonth}`} className="mt-1 shrink-0 rounded-md border border-line bg-white px-3 py-1.5 text-sm font-medium hover:bg-cream">🖨 طباعة تحويلات الكل</Link>
      </div>
      {rows.length === 0 ? <Empty title="لا يوجد موظفون لعرض تارجتهم" /> : (
        <Table head={["الموظف", "الدور", "المقياس", "المدة", "المنجز", "التارجت", "التقدم", ...(editable ? [""] : [])]}>
          {rows.map(({ e, metricLabel, done, target, starts, ends }) => (
            <tr key={e.id}><td className={td + " font-medium"}>{e.full_name}</td><td className={td}>{e.role_name_ar}</td>
              <td className={td}>{metricLabel}</td>
              <td className={td + " text-xs text-ink-500"}>{starts && ends ? `${fmtDay(starts)} ← ${fmtDay(ends)}` : "—"}</td>
              <td className={td}>{e.role_code === "tele_sales"
                ? <Link href={`/targets/handoffs?emp=${e.id}&from=${starts ?? firstOfMonth}&to=${ends ?? endOfMonth}`} className="font-semibold text-burgundy-700 hover:underline">{fmtNum(done)} ↗</Link>
                : fmtNum(done)}</td>
              <td className={td}>{target == null ? <span className="text-ink-500">غير محدد</span> : fmtNum(target)}</td>
              <td className={td + " min-w-40"}>{target ? <Progress value={done} max={target} /> : "—"}</td>
              {editable && <td className={td}>{starts ? <DeleteTarget employee={e.id} startsOn={starts} name={e.full_name} /> : null}</td>}</tr>))}
        </Table>)}
      {editable && rows.length > 0 && (
        <div className="mt-6 max-w-xl"><Card title="تحديد تارجت">
          <ActionForm action={setTargetAction} submit="حفظ التارجت">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="من تاريخ" name="starts_on" type="date" defaultValue={firstOfMonth} required />
              <Field label="إلى تاريخ" name="ends_on" type="date" defaultValue={endOfMonth} required />
            </div>
            <TargetEmployeePicker employees={rows.map(({ e }) => ({ id: e.id, name: e.full_name, role: e.role_name_ar }))} />
            <Field label="عدد العملاء (التارجت)" name="value" type="number" min="0" step="1" required />
          </ActionForm>
          <p className="mt-3 text-xs text-ink-500">حدّد المدة، اختار الموظفين (تقدر تختار كذا واحد مرة واحدة)، واكتب الرقم. التيلي سيلز: عدد العملاء المحوّلين للسيلز. السيلز: عدد العقود المقفولة. كل تعديل يُسجَّل في سجل التدقيق.</p>
        </Card></div>)}
    </>
  );
}
