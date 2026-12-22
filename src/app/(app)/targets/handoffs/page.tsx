import { requirePerm, requireSession } from "@/lib/auth";
import { employeeList, handoffBreakdown } from "@/server/data";
import { Badge, Card, Empty, PageHeader, Table, td } from "@/components/ui";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { REJECT_REASON } from "@/lib/labels";
import { PrintButton } from "@/components/print-button";
import Link from "next/link";

export const metadata = { title: "تفصيل التحويلات للسيلز" };
export const dynamic = "force-dynamic";

const STATUS: Record<string, { label: string; tone: "ok" | "bad" | "warn" | "ink" }> = {
  accepted: { label: "قبل", tone: "ok" },
  rejected: { label: "رفض", tone: "bad" },
  pending_review: { label: "بانتظار الرد", tone: "warn" },
  pending_distribution: { label: "بانتظار التوزيع", tone: "warn" },
};

export default async function HandoffBreakdown({ searchParams }: { searchParams: Promise<{ emp?: string; from?: string; to?: string }> }) {
  const s = await requireSession(); await requirePerm(s, "targets.view");
  const { emp, from, to } = await searchParams;
  if (!emp || !from || !to) return <Empty title="بيانات ناقصة" />;
  const name = (await employeeList(s.userId)).find((e: any) => e.id === emp)?.full_name ?? "الموظف";
  const rows = await handoffBreakdown(s.userId, emp, from, to) as any[];
  const n = (st: string) => rows.filter((r) => r.status === st).length;
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <PageHeader title={`تحويلات ${name} للسيلز`} sub={`من ${fmtDate(from)} إلى ${fmtDate(to)}`} />
        <div className="pt-1"><PrintButton /></div>
      </div>
      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        <span className="rounded-lg bg-cream px-3 py-1.5 font-semibold">الإجمالي: {rows.length}</span>
        <span className="rounded-lg bg-ok/10 px-3 py-1.5 font-semibold text-ok">قبل: {n("accepted")}</span>
        <span className="rounded-lg bg-bad/10 px-3 py-1.5 font-semibold text-bad">رفض: {n("rejected")}</span>
        <span className="rounded-lg bg-warn/10 px-3 py-1.5 font-semibold text-warn">بانتظار: {n("pending_review") + n("pending_distribution")}</span>
      </div>
      {rows.length === 0 ? <Empty title="مفيش تحويلات في المدة دي" /> : (
        <Card>
          <Table head={["العميل", "المرسَل له", "الحالة", "بريف التيلي", "السبب / البريف", "التاريخ"]}>
            {rows.map((r) => {
              const st = STATUS[r.status] ?? { label: r.status, tone: "ink" as const };
              const detail = r.status === "rejected"
                ? [r.reject_reason ? (REJECT_REASON[r.reject_reason] ?? r.reject_reason) : null, r.reject_note].filter(Boolean).join(" — ")
                : [r.accept_reason, r.brief, r.sales_note].filter(Boolean).join(" — ");
              return (
                <tr key={r.lead_id}>
                  <td className={td}><Link href={`/leads/${r.lead_id}`} className="font-medium text-burgundy-700 hover:underline">{r.business_name || r.client_name}</Link>
                    {r.business_name && <span className="block text-xs text-ink-500">{r.client_name}</span>}</td>
                  <td className={td}>{r.to_name ?? "—"}</td>
                  <td className={td}><Badge tone={st.tone}>{st.label}</Badge></td>
                  <td className={td + " max-w-xs whitespace-pre-wrap text-sm"}>{r.sales_brief || "—"}</td>
                  <td className={td + " whitespace-pre-wrap text-sm"}>{detail || "—"}</td>
                  <td className={td + " text-xs text-ink-500"}>{fmtDateTime(r.decided_at ?? r.handed_at)}</td>
                </tr>);
            })}
          </Table>
        </Card>)}
    </>
  );
}
