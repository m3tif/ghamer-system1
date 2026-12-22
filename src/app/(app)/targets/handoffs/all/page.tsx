import { requirePerm, requireSession } from "@/lib/auth";
import { employeeList, handoffBreakdown } from "@/server/data";
import { Badge, Empty, PageHeader, Table, td } from "@/components/ui";
import { PrintButton } from "@/components/print-button";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { REJECT_REASON } from "@/lib/labels";

export const metadata = { title: "طباعة تحويلات كل الموظفين" };
export const dynamic = "force-dynamic";

const STATUS: Record<string, { label: string; tone: "ok" | "bad" | "warn" | "neutral" }> = {
  accepted: { label: "قبل", tone: "ok" },
  rejected: { label: "رفض", tone: "bad" },
  pending_review: { label: "بانتظار الرد", tone: "warn" },
  pending_distribution: { label: "بانتظار التوزيع", tone: "warn" },
};

export default async function AllHandoffs({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const s = await requireSession(); await requirePerm(s, "targets.view");
  const sp = await searchParams;
  const now = new Date();
  const from = sp.from || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const lom = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const to = sp.to || `${lom.getFullYear()}-${String(lom.getMonth() + 1).padStart(2, "0")}-${String(lom.getDate()).padStart(2, "0")}`;

  const teles: any[] = (await employeeList(s.userId)).filter((e) => e.is_active && e.role_code === "tele_sales");
  const sections = await Promise.all(teles.map(async (e) => ({ e, rows: (await handoffBreakdown(s.userId, e.id, from, to)) as any[] })));
  const withData = sections.filter((x) => x.rows.length > 0);

  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <PageHeader title="تحويلات كل الموظفين للسيلز" sub={`من ${fmtDate(from)} إلى ${fmtDate(to)}`} />
        <div className="pt-1"><PrintButton label="طباعة الكل" /></div>
      </div>
      {withData.length === 0 ? <Empty title="مفيش تحويلات في المدة دي" /> : withData.map(({ e, rows }, i) => {
        const n = (st: string) => rows.filter((r) => r.status === st).length;
        return (
          <section key={e.id} className={i < withData.length - 1 ? "mb-8 print:break-after-page" : "mb-8"}>
            <h2 className="mb-1 text-lg font-extrabold" style={{ color: "#1b2a41" }}>{e.full_name}</h2>
            <div className="mb-3 flex flex-wrap gap-2 text-sm">
              <span className="rounded-lg bg-cream px-3 py-1 font-semibold">الإجمالي: {rows.length}</span>
              <span className="rounded-lg bg-ok/10 px-3 py-1 font-semibold text-ok">قبل: {n("accepted")}</span>
              <span className="rounded-lg bg-bad/10 px-3 py-1 font-semibold text-bad">رفض: {n("rejected")}</span>
              <span className="rounded-lg bg-warn/10 px-3 py-1 font-semibold text-warn">بانتظار: {n("pending_review") + n("pending_distribution")}</span>
            </div>
            <Table head={["العميل", "المرسَل له", "الحالة", "بريف التيلي", "السبب / البريف", "التاريخ"]}>
              {rows.map((r) => {
                const st = STATUS[r.status] ?? { label: r.status, tone: "neutral" as const };
                const detail = r.status === "rejected"
                  ? [r.reject_reason ? (REJECT_REASON[r.reject_reason] ?? r.reject_reason) : null, r.reject_note].filter(Boolean).join(" — ")
                  : [r.accept_reason, r.brief, r.sales_note].filter(Boolean).join(" — ");
                return (
                  <tr key={r.lead_id}>
                    <td className={td}>{r.business_name || r.client_name}{r.business_name && <span className="block text-xs text-ink-500">{r.client_name}</span>}</td>
                    <td className={td}>{r.to_name ?? "—"}</td>
                    <td className={td}><Badge tone={st.tone}>{st.label}</Badge></td>
                    <td className={td + " max-w-xs whitespace-pre-wrap text-sm"}>{r.sales_brief || "—"}</td>
                    <td className={td + " max-w-xs whitespace-pre-wrap text-sm"}>{detail || "—"}</td>
                    <td className={td + " whitespace-nowrap text-xs text-ink-500"}>{fmtDateTime(r.decided_at ?? r.handed_at)}</td>
                  </tr>);
              })}
            </Table>
          </section>);
      })}
    </>
  );
}
