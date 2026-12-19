import { can, requirePerm, requireSession } from "@/lib/auth";
import { employeeList, perfTarget } from "@/server/data";
import { Card, Empty, PageHeader, Progress, Table, td } from "@/components/ui";
import { ActionForm, Field } from "@/components/forms";
import { TargetEmployeePicker } from "@/components/target-picker";
import { setTargetAction } from "@/server/actions";
import { fmtNum, monthStart } from "@/lib/format";

export const metadata = { title: "التارجت" };
export const dynamic = "force-dynamic";

export default async function Targets() {
  const s = await requireSession(); await requirePerm(s, "targets.view");
  const month = monthStart();
  const emps: any[] = (await employeeList(s.userId)).filter((e) => e.is_active && ["tele_sales", "sales_rep"].includes(e.role_code));
  const rows = await Promise.all(emps.map(async (e) => {
    const pt = await perfTarget(s.userId, e.id, month);
    return { e, metricLabel: e.role_code === "sales_rep" ? "عقود مغلقة" : "عملاء محوّلون للسيلز", done: Number(pt.done), target: pt.goal == null ? null : Number(pt.goal) };
  }));
  const editable = can(s, "targets.edit");
  return (
    <>
      <PageHeader title="التارجت" sub="لكل موظف تارجت شهري: التيلي سيلز على عدد العملاء اللي يحوّلهم للسيلز، والسيلز على عدد العقود اللي يقفلها." />
      {rows.length === 0 ? <Empty title="لا يوجد موظفون لعرض تارجتهم" /> : (
        <Table head={["الموظف", "الدور", "المقياس", "المنجز", "التارجت", "التقدم"]}>
          {rows.map(({ e, metricLabel, done, target }) => (
            <tr key={e.id}><td className={td + " font-medium"}>{e.full_name}</td><td className={td}>{e.role_name_ar}</td>
              <td className={td}>{metricLabel}</td><td className={td}>{fmtNum(done)}</td>
              <td className={td}>{target == null ? <span className="text-ink-500">غير محدد</span> : fmtNum(target)}</td>
              <td className={td + " min-w-40"}>{target ? <Progress value={done} max={target} /> : "—"}</td></tr>))}
        </Table>)}
      {editable && rows.length > 0 && (
        <div className="mt-6 max-w-xl"><Card title="تحديد تارجت لهذا الشهر">
          <ActionForm action={setTargetAction} submit="حفظ التارجت">
            <input type="hidden" name="month" value={month} />
            <TargetEmployeePicker employees={rows.map(({ e }) => ({ id: e.id, name: e.full_name, role: e.role_name_ar }))} />
            <Field label="عدد العملاء (التارجت الشهري)" name="value" type="number" min="0" step="1" required />
          </ActionForm>
          <p className="mt-3 text-xs text-ink-500">تقدر تحدّد كذا موظف وتحطّلهم نفس الرقم مرة واحدة. التيلي سيلز: عدد العملاء المحوّلين للسيلز. السيلز: عدد العقود المقفولة. كل تعديل يُسجَّل في سجل التدقيق.</p>
        </Card></div>)}
    </>
  );
}
