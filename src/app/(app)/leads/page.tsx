import Link from "next/link";
import { can, requirePerm, requireSession } from "@/lib/auth";
import { addedCounts, employeeList, hasManualOrder, listLeads, myOutcomes, salesReps } from "@/server/data";
import { Badge, ButtonLink, Empty, PageHeader, Table, td } from "@/components/ui";
import { SearchBox } from "@/components/search-box";
import { QuickAdd } from "@/components/quick-add";
import { LeadsTable } from "@/components/leads-table";
import { CopyToolbar } from "@/components/copy-toolbar";
import { MoreRows } from "@/components/leads-more";
import { LeadsHScroll } from "@/components/leads-hscroll";
import { LeadsMarks } from "@/components/leads-marks";
import { normalizeLeadQuery } from "@/server/leads-view";
import { CopyLink, CopyPhone, DeleteMonth, HideMonth, RenameClient } from "@/components/leads-cells";
import { hostOf, safeHttpUrl } from "@/lib/url";
import { inputCls } from "@/components/forms";
import { fmtDate, fmtDateTime, getTimezone, tzLabel } from "@/lib/format";
import { HANDOFF_STATUS, HANDOFF_TONE, LEAD_STATUS, TEMPERATURE } from "@/lib/labels";

export const metadata = { title: "العملاء اللي ضفتهم" };
export const dynamic = "force-dynamic";

type SP = { from?: string; to?: string; q?: string; status?: string; month?: string; creator?: string; sales?: string; tab?: string; handed?: string; temp?: string; sort?: string; dir?: string; hidden?: string };
const CHUNK = 40;

export default async function LeadsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await requireSession(); await requirePerm(s, "leads.view");
  const sp = await searchParams;
  const manualOrder = await hasManualOrder(s.userId);
  const f = normalizeLeadQuery(s, sp, manualOrder);
  const { employee, wide, canHide, month, creator, sales: salesF, temp, status, sort, dir, hidden: hiddenF } = f;
  const isTele = s.role === "tele_sales";
  const tab = sp.tab === "handed" && can(s, "leads.handoff") ? "handed" : sp.tab === "received" && isTele ? "received" : sp.tab === "transferred" && isTele ? "transferred" : sp.tab === "recycle" && isTele ? "recycle" : "mine";
  const inList = tab !== "handed";
  const fresh = tab === "recycle";
  const emps = wide ? (await employeeList(s.userId)).filter((e: any) => ["tele_sales", "sales_rep", "tele_sales_manager", "sales_manager"].includes(e.role_code)) : [];
  const canHand = can(s, "leads.handoff");
  const [list, counts, allOutcomes, reps] = await Promise.all([
    inList ? listLeads(s.userId, { q: f.q, status, size: CHUNK, offset: 0, month, creator, sales: salesF, temp, sort, dir, hidden: hiddenF, scope: f.scope, fresh }) : { rows: [], total: 0 },
    employee ? addedCounts(s.userId, s.userId) : null,
    tab === "handed" ? myOutcomes(s.userId, f.q) : [],
    canHand ? salesReps(s.userId) : [],
  ]);
  const { rows, total } = list;
  const tz = tzLabel(getTimezone());
  // «تم تحويلها إلى السيلز»: filter by the day they were handed (company time zone)
  const zone = getTimezone();
  const dayOf = (d: string | Date) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(d));
  const today = dayOf(new Date());
  const shift = (day: string, n: number) => { const x = new Date(day + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const monthStart = today.slice(0, 8) + "01";
  const prevMonthStart = (() => { const x = new Date(monthStart + "T12:00:00Z"); x.setUTCMonth(x.getUTCMonth() - 1); return x.toISOString().slice(0, 10); })();
  const isDay = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const from = isDay(sp.from) ? sp.from! : null, to = isDay(sp.to) ? sp.to! : null;
  const outcomes = (allOutcomes as any[]).filter((o) => { if (!from && !to) return true; if (!o.handed_off_at) return false; const d = dayOf(o.handed_off_at); return (!from || d >= from) && (!to || d <= to); });
  const PRESETS: [string, string, string][] = [["النهارده", today, today], ["امبارح", shift(today, -1), shift(today, -1)], ["آخر 7 أيام", shift(today, -6), today],
    ["الشهر ده", monthStart, today], ["الشهر اللي فات", prevMonthStart, shift(monthStart, -1)]];
  const handedHref = (a: string | null, b: string | null) => `/leads?tab=handed${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}${a ? `&from=${a}` : ""}${b ? `&to=${b}` : ""}`;
  const q = { q: f.q, status, month: sp.month, creator, sales: salesF, temp, sort, dir, hidden: hiddenF, tab: tab === "received" || tab === "transferred" || tab === "recycle" ? tab : undefined };
  const filtered = !!(sp.q || status || sp.month || temp || creator || salesF || hiddenF);
  const tabCls = (on: boolean) => `rounded-md px-3.5 py-2 text-sm ${on ? "bg-burgundy-600 font-semibold text-white" : "border border-line bg-white hover:bg-cream"}`;
  return (
    <>
      <PageHeader title={tab === "received" ? "الداتا المستلمة" : tab === "transferred" ? "الداتا المنقولة" : tab === "recycle" ? "الداتا الجديدة" : employee ? "العملاء اللي ضفتهم" : "العملاء"}
        sub={tab === "recycle" ? `${total} عميل جديد في قايمتك` : tab === "transferred" ? `${total} عميل اتنقلوا ليك من موظف تاني` : tab !== "received" && counts && employee ? `أضفت ${counts.total} عميل · ${counts.this_month} هذا الشهر · حوّلت ${counts.handed_off} (قُبل ${counts.accepted}، رُفض ${counts.rejected})` : tab === "received" ? `${total} عميل وصلوك من الإدارة عن طريق توزيع الداتا (منفصلين عن اللي ضفتهم بنفسك)` : tab === "mine" ? `${total} سجل ضمن صلاحياتك` : undefined}
        actions={can(s, "leads.create") ? <ButtonLink href="/leads/new">+ تسجيل عميل جديد</ButtonLink> : null} />
      {sp.handed && <p role="status" className="mb-4 rounded-md border border-ok/30 bg-ok/5 px-3 py-2 text-sm text-ok">تم إرسال العميل إلى السيلز. لا يُعتبر مقبولًا حتى يقرر السيلز، وستصلك نتيجة القرار في الإشعارات.</p>}
      {(canHand || isTele) && (
        <div className="mb-4 flex gap-2" role="tablist">
          <Link href="/leads" role="tab" aria-selected={tab === "mine"} className={tabCls(tab === "mine")}>{isTele ? "العملاء اللي ضفتهم" : "عملائي الحاليون"}</Link>
          {isTele && <Link href="/leads?tab=received" role="tab" aria-selected={tab === "received"} className={tabCls(tab === "received")}>الداتا المستلمة</Link>}
          {isTele && <Link href="/leads?tab=transferred" role="tab" aria-selected={tab === "transferred"} className={tabCls(tab === "transferred")}>الداتا المنقولة</Link>}
          {isTele && <Link href="/leads?tab=recycle" role="tab" aria-selected={tab === "recycle"} className={tabCls(tab === "recycle")}>الداتا الجديدة</Link>}
          <Link href="/leads?tab=handed" role="tab" aria-selected={tab === "handed"} className={tabCls(tab === "handed")}>تم تحويلها إلى السيلز</Link>
        </div>)}
      {inList ? (<>
        {tab === "mine" && can(s, "leads.create") && <QuickAdd today={fmtDate(new Date())} />}
        <form className="mb-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center" role="search">
          {(tab === "received" || tab === "transferred" || tab === "recycle") && <input type="hidden" name="tab" value={tab} />}
          <SearchBox className="col-span-2 sm:min-w-64 sm:max-w-md sm:flex-1" />
          <select name="status" defaultValue={status ?? ""} className={inputCls + " w-full sm:w-auto"} aria-label="الحالة">
            <option value="">كل الحالات</option>{Object.entries(LEAD_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <select name="temp" defaultValue={temp ?? ""} className={inputCls + " w-full sm:w-auto"} aria-label="درجة العميل">
            <option value="">كل الدرجات</option>{Object.entries(TEMPERATURE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <input type="month" name="month" defaultValue={sp.month} className={inputCls + " w-full sm:w-auto"} aria-label="الشهر والسنة" />
          {wide && emps.length > 0 && (
            <select name="creator" defaultValue={creator ?? ""} className={inputCls + " w-full sm:w-auto"} aria-label="الموظف الذي أضاف">
              <option value="">كل الموظفين (Hunter)</option>{emps.map((e: any) => <option key={e.id} value={e.id}>{e.full_name}</option>)}
            </select>)}
          {wide && emps.length > 0 && (
            <select name="sales" defaultValue={salesF ?? ""} className={inputCls + " w-full sm:w-auto"} aria-label="السيلز المسؤول">
              <option value="">كل السيلز</option>{emps.filter((e: any) => ["sales_rep", "sales_manager"].includes(e.role_code)).map((e: any) => <option key={e.id} value={e.id}>{e.full_name}</option>)}
            </select>)}
          {canHide && (
            <select name="hidden" defaultValue={hiddenF ?? ""} className={inputCls + " w-full sm:w-auto"} aria-label="الإخفاء">
              <option value="">العملاء الظاهرون</option><option value="hidden">المخفيون فقط</option><option value="all">الظاهرون + المخفيون</option>
            </select>)}
          <input type="hidden" name="sort" value={sort} /><input type="hidden" name="dir" value={dir} />
          <button className="rounded-md bg-burgundy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-burgundy-700">تصفية</button>
          {filtered && <Link href="/leads" className="text-sm text-burgundy-600 underline">مسح الفلاتر</Link>}
        </form>
        {isTele && f.q && <p className="mb-2 rounded-md bg-cream px-3 py-1.5 text-xs text-charcoal">🔎 البحث شغال على كل عملائك: اللي ضفتهم، والداتا المستلمة، واللي حوّلتيهم للسيلز.</p>}
        <p className="mb-2 text-xs text-ink-500">{fresh ? `${total} نتيجة · اضغط على اسم العميل لفتحه، وعلى خانة الملاحظات لإضافة ملاحظة.` : `${total} نتيجة · التواريخ بـ${tz} · اضغط على اسم العميل لفتحه، وعلى الحالة أو الدرجة أو الشهر لتصفية الجدول، وعلى الملاحظات لتعديلها.`}</p>
        {canHide && creator && month && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-white px-3 py-2 text-sm">
            <span className="text-ink-500">إجراء جماعي لهذا الموظف والشهر:</span>
            <HideMonth emp={creator} empName={emps.find((e: any) => e.id === creator)?.full_name ?? "الموظف"} month={sp.month!} hide={hiddenF !== "hidden"} count={total} />
            {s.role === "super_admin" && <DeleteMonth emp={creator} empName={emps.find((e: any) => e.id === creator)?.full_name ?? "الموظف"} month={sp.month!} count={total} />}
          </div>)}
        {rows.length > 0 && !fresh && (
          // both tool bars stay on screen while scrolling the list
          <div className="sticky top-14 z-20 mb-2 space-y-1.5 rounded-lg bg-cream/95 pb-1 shadow-md backdrop-blur lg:top-2" data-testid="leads-tools">
            <CopyToolbar total={Number(total)} />
            <LeadsMarks manualActive={sort === "manual"} />
          </div>)}
        {rows.length > 0 && !fresh && <LeadsHScroll />}
        {rows.length === 0 ? <Empty title="لا توجد نتائج" hint={filtered ? "جرّب تغيير البحث أو الفلاتر." : "سجّل أول عميل ليظهر هنا."} /> : (
          <LeadsTable rows={rows} q={q} sort={sort} dir={dir} canHide={canHide} canDelete={s.role === "super_admin"} me={s.userId} canEdit={can(s, "leads.edit")} canSend={canHand} reps={reps} tz={tz} wide={wide} fresh={fresh}
            more={<MoreRows key={JSON.stringify(q) + ':' + total} query={q} initialCount={rows.length} total={Number(total)} stamp={Date.now()} />} />)}
      </>) : (<>
        <form className="mb-3 flex flex-wrap items-center gap-2" role="search">
          <input type="hidden" name="tab" value="handed" />
          <SearchBox className="min-w-64 max-w-md flex-1" />
          <label className="flex items-center gap-1 text-sm text-ink-500">من<input type="date" name="from" defaultValue={from ?? ""} className={inputCls + " w-40"} /></label>
          <label className="flex items-center gap-1 text-sm text-ink-500">إلى<input type="date" name="to" defaultValue={to ?? ""} className={inputCls + " w-40"} /></label>
          <button className="rounded-md bg-burgundy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-burgundy-700">بحث</button>
          {(sp.q || from || to) && <Link href="/leads?tab=handed" className="text-sm text-burgundy-600 underline">مسح البحث والتاريخ</Link>}
        </form>
        <div className="mb-3 flex flex-wrap items-center gap-1.5 text-sm" aria-label="فترة التحويل">
          <span className="text-ink-500">فترة التحويل:</span>
          <Link href={handedHref(null, null)} className={`rounded-full px-3 py-1 ${!from && !to ? "bg-charcoal text-white" : "border border-line bg-white hover:bg-cream"}`}>كل الأوقات</Link>
          {PRESETS.map(([label, a, b]) => (
            <Link key={label} href={handedHref(a, b)} className={`rounded-full px-3 py-1 ${from === a && to === b ? "bg-charcoal text-white" : "border border-line bg-white hover:bg-cream"}`}>{label}</Link>))}
        </div>
        <p className="mb-2 text-xs text-ink-500">
          {outcomes.length} عميل{sp.q ? " (نتيجة البحث)" : ""}{from || to ? ` · ${from === to ? `يوم ${from}` : `من ${from ?? "البداية"} لـ ${to ?? "النهارده"}`}` : ""} · اتقبل {outcomes.filter((o: any) => o.handoff_status === "accepted").length}
          {" "}· مستني قرار السيلز {outcomes.filter((o: any) => String(o.handoff_status).startsWith("pending")).length}
          {" "}· اترفض {outcomes.filter((o: any) => o.handoff_status === "rejected").length}
        </p>
        {outcomes.length === 0 ? <Empty title={sp.q || from || to ? "لا توجد نتائج" : "لم تحوّل أي عميل بعد"} hint={from || to ? "مفيش عملاء اتحوّلوا في الفترة دي. جرّب فترة تانية." : sp.q ? "جرّب جزء من الرقم أو الاسم." : "أرسل العميل للسيلز من زر «إرسال للسيلز» في الجدول أو من صفحة العميل."} /> : (
        <Table head={["العميل", "رقم الهاتف", "رابط المتجر", "وقت التحويل", "حالة التحويل", "السيلز", "وقت القرار", "نتيجة الصفقة"]}>
          {outcomes.map((o: any) => (
            <tr key={o.lead_id}><td className={td + " font-medium"}><span className="inline-flex items-center gap-1"><Link href={`/leads/${o.lead_id}`} className="text-burgundy-700 hover:underline">{o.client_name}</Link>{can(s, "leads.edit") && <RenameClient leadId={o.lead_id} name={o.client_name} />}</span>{o.business_name && <span className="block text-xs text-ink-500">{o.business_name}</span>}</td>
              <td className={td + " whitespace-nowrap"}>{o.phone ? <CopyPhone phone={o.phone} /> : <span className="text-ink-300">—</span>}</td>
              <td className={td + " max-w-56"}>{(() => { const u = safeHttpUrl(o.store_url); return u
                ? <CopyLink url={u}><a href={u} target="_blank" rel="noopener noreferrer" dir="ltr" title={u} className="block min-w-0 truncate text-burgundy-600 underline">{hostOf(u)}</a></CopyLink>
                : o.store_url ? <CopyLink url={o.store_url}><span dir="ltr" className="block min-w-0 truncate text-ink-500">{o.store_url}</span></CopyLink> : <span className="text-ink-300">—</span>; })()}</td><td className={td + " whitespace-nowrap text-ink-500"}>{fmtDateTime(o.handed_off_at)}</td>
              <td className={td}><Badge tone={HANDOFF_TONE[o.handoff_status] ?? "neutral"}>{HANDOFF_STATUS[o.handoff_status] ?? "—"}</Badge></td>
              <td className={td}>{o.to_name ?? "—"}</td><td className={td + " whitespace-nowrap text-ink-500"}>{fmtDateTime(o.decided_at)}</td>
              <td className={td}>{o.deal_outcome === "won" ? <Badge tone="ok">تم التعاقد</Badge> : o.deal_outcome === "lost" ? <Badge tone="bad">خسرناه</Badge> : o.deal_outcome === "open" ? <Badge tone="warn">قيد التفاوض</Badge> : "—"}</td></tr>))}
        </Table>)}
      </>)}
    </>
  );
}
