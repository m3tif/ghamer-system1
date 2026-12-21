import { ActionForm, Field, Hidden } from "@/components/forms";
import { renewContractAction } from "@/server/actions";
import { opsPeriods } from "@/server/data";
import { fmtDate, fmtDateTime } from "@/lib/format";

/** Contract-period history (each renewal kept as a log) plus a renew form for whoever can edit the client. */
export async function OpsPeriods({ uid, opsId, canEdit }: { uid: string; opsId: string; canEdit: boolean }) {
  const periods = await opsPeriods(uid, opsId);
  return (
    <div className="space-y-4">
      {periods.length > 0 ? (
        <ul className="space-y-2 text-sm">{periods.map((p, i) => (
          <li key={p.id} className="rounded-md border border-line p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold" dir="ltr">{fmtDate(p.start_date)} ← {p.end_date ? fmtDate(p.end_date) : "—"}</span>
              {i === 0 && <span className="rounded-full bg-burgundy-600/10 px-2 py-0.5 text-xs font-bold text-burgundy-700">الحالي</span>}
            </div>
            {p.note && <p className="mt-1 whitespace-pre-wrap text-ink-600">{p.note}</p>}
            <p className="mt-1 text-xs text-ink-500">{p.by_name ?? "—"} · {fmtDateTime(p.created_at)}</p>
          </li>))}</ul>
      ) : <p className="text-sm text-ink-500">لسه مفيش مدة تعاقد مسجّلة.</p>}
      {canEdit && (
        <div className="border-t border-line pt-4">
          <p className="mb-2 text-xs font-semibold text-ink-500">تجديد / إضافة مدة جديدة</p>
          <ActionForm action={renewContractAction} submit="سجّل المدة" tone="quiet">
            <Hidden name="ops_id" value={opsId} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="بداية التعاقد" name="start_date" type="date" required />
              <Field label="نهاية التعاقد" name="end_date" type="date" />
            </div>
            <Field label="ملاحظة (اختياري)" name="note" placeholder="مثال: تجديد سنة تانية" />
          </ActionForm>
          <p className="mt-2 text-xs text-ink-500">المدة الجديدة بتبقى الحالية، والقديمة بتتحفظ في السجل.</p>
        </div>)}
    </div>
  );
}
