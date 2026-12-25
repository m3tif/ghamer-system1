import { tx } from "@/lib/db";
import { toLatinDigits } from "@/lib/normalize";

const esc = (s: string) => s.replace(/[\\%_]/g, "\\$&");
export const PAGE_SIZE = 20;

export const PAGE_SIZES = [25, 50, 100];
export type LeadFilter = { q?: string; status?: string; page?: number; size?: number; offset?: number; month?: string; creator?: string; sales?: string; temp?: string; sort?: string; dir?: string; hidden?: string; scope?: string; fresh?: boolean };
export type LeadRow = {
  id: string; client_id: string; name: string; business_name: string | null; phone: string | null; store_url: string | null;
  lead_status: string; lead_temperature: string | null; call_notes: string | null; next_followup_at: string | null; created_at: string; has_whatsapp: boolean | null;
  last_contact_at: string | null; original_creator_id: string; creator_name: string | null; assigned_sales_id: string | null; sales_name: string | null;
  handed_off: boolean; dup_attempts: number; total: number; hidden_at: string | null; hidden_by_name: string | null; hidden_reason: string | null;
  pos: number | null; colors: Record<string, string>;
  received_at: string | null; received_from: string | null; batch_name: string | null; source: string | null;
  block_handoff?: boolean;
  fresh_mine?: boolean;   // given to this tele in «الداتا الجديدة»: can go to sales whatever the old result was
  new_note?: string | null;   // «الداتا الجديدة»: last note written after the lead was given out again
};
export async function listLeads(uid: string, o: LeadFilter) {
  const size = PAGE_SIZES.includes(o.size ?? 0) ? o.size! : PAGE_SIZES[0];
  const page = Math.max(1, o.page ?? 1);
  const offset = o.offset ?? (page - 1) * size;
  const q = o.q?.trim() || null;
  // a query is treated as a phone number only when it is made of digits/separators (not when a name contains digits)
  const asDigits = q ? toLatinDigits(q) : "";
  const phone = q && /^[+\d\s().-]{3,}$/.test(asDigits) && asDigits.replace(/\D/g, "").length >= 3 ? asDigits.replace(/\D/g, "") : null;
  const rows = await tx(uid, async (c) => {
    const res = await c.query(
      "select * from app.list_leads($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
      [phone ? null : q, phone, o.status || null, o.month || null, o.creator || null, o.sales || null, o.temp || null, o.sort || null, o.dir || null, size, offset, o.hidden || null, o.scope || null]);
    const list = res.rows as LeadRow[];
    if (list.length) {
      // mark leads whose phone belongs to a real working client (has operations) — these can't be handed to sales
      const b = await c.query("select id from app.leads_active_client($1::uuid[])", [list.map((x) => x.id)]);
      const blocked = new Set<string>(b.rows.map((x: { id: string }) => x.id));
      for (const row of list) row.block_handoff = blocked.has(row.id);
      if (o.fresh) {
        const n = await c.query(`select distinct on (n.lead_id) n.lead_id, n.body from lead_notes n join leads l on l.id = n.lead_id
          where n.lead_id = any($1::uuid[]) and n.deleted_at is null and (l.recycled_at is null or n.created_at >= l.recycled_at)
          order by n.lead_id, n.created_at desc, n.id desc`, [list.map((x) => x.id)]);
        const notes = new Map<string, string>(n.rows.map((x: { lead_id: string; body: string }) => [x.lead_id, x.body]));
        const m = await c.query("select id from leads where id = any($1::uuid[]) and recycle_batch is not null and current_owner_id = $2", [list.map((x) => x.id), uid]);
        const mine = new Set<string>(m.rows.map((x: { id: string }) => x.id));
        for (const row of list) { row.new_note = notes.get(row.id) ?? null; row.fresh_mine = mine.has(row.id); }
      }
    }
    return list;
  });
  return { rows, total: rows[0]?.total ?? 0, page, size };
}

/** How many leads a person added (all time / this month / handed to Sales / accepted / rejected). Counts the real records, not what is visible. */
export async function addedCounts(uid: string, emp?: string | null) {
  return (await tx(uid, (c) => c.query("select * from app.added_counts($1)", [emp ?? null]))).rows[0] as
    { total: number; this_month: number; handed_off: number; accepted: number; rejected: number };
}

export async function getLead(uid: string, id: string) {
  return tx(uid, async (c) => {
    const r = (await c.query(
      `select l.*, c.name, c.business_name, c.industry, c.country, c.city, c.contact_person, c.original_source, c.status client_status, c.is_legacy,
              app.emp_name(l.original_creator_id) creator, app.emp_name(l.current_owner_id) owner, app.emp_name(l.assigned_sales_id) sales,
        (select coalesce(json_agg(x), '[]') from (select * from client_contacts where client_id = l.client_id order by is_primary desc, created_at) x) contacts,
        (select coalesce(json_agg(x), '[]') from (select * from client_stores where client_id = l.client_id order by created_at) x) stores,
        (select coalesce(json_agg(x), '[]') from (select a.*, app.emp_name(a.created_by) by_name from lead_activities a where lead_id = l.id order by created_at desc limit 200) x) activities,
        (select coalesce(json_agg(x), '[]') from (select a.*, app.emp_name(a.from_employee_id) from_name, app.emp_name(a.to_employee_id) to_name, app.emp_name(a.assigned_by) by_name
            from lead_assignments a where lead_id = l.id order by created_at desc) x) assignments,
        (select coalesce(json_agg(x), '[]') from (select ${MCOLS}, app.meeting_link(m.id) meeting_url, app.emp_name(m.sales_rep_id) rep_name, app.emp_name(m.tele_sales_id) tele_name from meetings m where lead_id = l.id order by created_at desc) x) meetings,
        (select coalesce(json_agg(x), '[]') from (select f.*, app.emp_name(f.owner_id) owner_name from follow_ups f where lead_id = l.id order by due_at desc) x) follow_ups,
        (select row_to_json(x) from (select id, stage from deals where lead_id = l.id order by created_at desc limit 1) x) deal,
        (select row_to_json(x) from (select h.id, h.status, h.note, h.handed_at, h.assigned_at, h.decided_at, h.reject_reason, h.reject_note, app.emp_name(h.from_employee_id) from_name, app.emp_name(h.to_employee_id) to_name, app.emp_name(h.decided_by) decided_by_name, h.to_employee_id
            from lead_handoffs h where h.lead_id = l.id order by h.handed_at desc limit 1) x) handoff
       from leads l join clients c on c.id = l.client_id where l.id = $1`, [id])).rows[0];
    if (!r) return null;
    const { contacts, stores, activities, assignments, meetings, follow_ups, deal, handoff, ...lead } = r;
    return { lead, contacts, stores, activities, assignments, meetings, followUps: follow_ups, deal: deal ?? null, handoff: handoff ?? null };
  });
}

/** true when a single lead's phone belongs to a real working client (has operations) — cannot be handed to sales */
export const leadBlockedHandoff = (uid: string, id: string) =>
  tx(uid, (c) => c.query("select 1 from app.leads_active_client($1::uuid[]) limit 1", [[id]])).then((r) => r.rows.length > 0);

export const salesReps = (uid: string) => tx(uid, (c) => c.query("select * from app.sales_reps()")).then((r) => r.rows as { id: string; full_name: string }[]);
export const assignable = (uid: string) => tx(uid, (c) => c.query("select * from app.assignable_employees()")).then((r) => r.rows as { id: string; full_name: string; role_code: string }[]);

export const MCOLS = `m.id, m.lead_id, m.tele_sales_id, m.sales_rep_id, m.scheduled_at, m.booking_notes, m.status, m.reschedule_count, m.confirmed_at,
  m.completed_at, m.created_at, m.updated_at, m.title, m.meeting_type, m.outcome, m.result_notes, m.next_step, m.next_step_at, m.outcome_at`;
export type MeetingTab = "upcoming" | "awaiting" | "done" | "cancelled";
const ACTIVE = "m.status in ('Scheduled','Confirmed','Rescheduled')";
/** upcoming = active AND still in the future. awaiting = active but its time has passed (needs a result). */
const TAB_SQL: Record<MeetingTab, string> = {
  upcoming: `${ACTIVE} and m.scheduled_at >= now()`,
  awaiting: `${ACTIVE} and m.scheduled_at < now()`,
  done: "m.status in ('Completed','No Show')",
  cancelled: "m.status = 'Cancelled'",
};
export async function listMeetings(uid: string, tab: MeetingTab, limit = 200) {
  return (await tx(uid, (c) => c.query("select * from app.list_meetings($1,$2)", [tab, limit]))).rows;
}
export async function meetingCounts(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.meeting_counts()"))).rows[0] as Record<MeetingTab, number>;
}
export async function meetingEvents(uid: string, meetingId: string) {
  return (await tx(uid, (c) => c.query("select e.*, app.emp_name(e.by_employee) by_name from meeting_events e where meeting_id = $1 order by at desc", [meetingId]))).rows as any[];
}

/** Leads assigned to this Sales person: waiting for his decision, accepted, rejected (history). */
export async function assignedLeads(uid: string, tab: "pending" | "accepted" | "rejected") {
  return tx(uid, async (c) => {
    if (tab === "pending") {
      return (await c.query(
        `select h.id handoff_id, l.id lead_id, c.id client_id, c.name, c.business_name, l.lead_temperature, l.required_services, l.call_notes, l.sales_brief, l.lead_status, h.note, h.handed_at,
                app.emp_name(h.from_employee_id) from_name, c.original_source,
                (select cc.phone from client_contacts cc where cc.client_id = c.id and cc.phone is not null order by cc.is_primary desc limit 1) phone
         from lead_handoffs h join leads l on l.id = h.lead_id join clients c on c.id = l.client_id
         where h.to_employee_id = $1 and h.status = 'pending_review' order by h.handed_at`, [uid])).rows as any[];
    }
    if (tab === "accepted") {
      return (await c.query(
        `select l.id lead_id, c.id client_id, c.name, c.business_name, l.lead_temperature, l.lead_status, l.next_followup_at,
                (select h.decided_at from lead_handoffs h where h.lead_id = l.id and h.status = 'accepted' order by h.decided_at desc limit 1) decided_at,
                app.emp_name(l.original_creator_id) from_name,
                (select cc.phone from client_contacts cc where cc.client_id = c.id and cc.phone is not null order by cc.is_primary desc limit 1) phone
         from leads l join clients c on c.id = l.client_id
         where l.assigned_sales_id = $1 and l.lead_status <> 'Pending Sales Review' order by l.updated_at desc limit 300`, [uid])).rows as any[];
    }
    return (await c.query("select * from app.my_handoff_decisions() where status = 'rejected'")).rows as any[];
  });
}

/** Keeps only the rows whose client matches the search text (name / store / phone in any format). Runs after the permission-filtered query. */
export async function filterByClientSearch<T extends { client_id?: string; lead_id?: string }>(uid: string, rows: T[], q?: string | null): Promise<T[]> {
  const text = q?.trim(); if (!text || rows.length === 0) return rows;
  const byClient = rows.some((r) => r.client_id);
  const ids = rows.map((r) => (byClient ? r.client_id : r.lead_id)).filter(Boolean) as string[];
  const sql = byClient ? "select id from unnest($1::uuid[]) id where app.client_matches(id, $2)"
                       : "select lid id from unnest($1::uuid[]) lid join leads l on l.id = lid where app.client_matches(l.client_id, $2)";
  const ok = new Set((await tx(uid, (c) => c.query(sql, [ids, text]))).rows.map((r: any) => r.id));
  return rows.filter((r) => ok.has((byClient ? r.client_id : r.lead_id) as string));
}

export async function listDeals(uid: string) {
  const r = await tx(uid, (c) => c.query(
    `select d.id, d.client_id, d.stage, d.win_probability, d.expected_value, d.updated_at, d.created_at, d.lead_id, c.name client_name, c.business_name,
            app.emp_name(d.owner_sales_id) owner_name, d.owner_sales_id, l.lead_temperature, d.lost_reason,
            (select cc.phone from client_contacts cc where cc.client_id = c.id and cc.phone is not null order by cc.is_primary desc, cc.created_at limit 1) phone,
            (select min(f.due_at) from follow_ups f where f.deal_id = d.id and f.status = 'open') followup_at,
            (select count(*) from follow_ups f where f.deal_id = d.id and f.status = 'open' and f.due_at < now())::int overdue
     from deals d join clients c on c.id = d.client_id join leads l on l.id = d.lead_id where d.archived_at is null order by d.updated_at desc limit 500`));
  return r.rows;
}

export async function getDeal(uid: string, id: string) {
  return tx(uid, async (c) => {
    const deal = (await c.query(
      `select d.*, c.name client_name, c.business_name, app.emp_name(d.owner_sales_id) owner_name, l.id lead_id_ref
       from deals d join clients c on c.id = d.client_id join leads l on l.id = d.lead_id where d.id = $1`, [id])).rows[0];
    if (!deal) return null;
    const brief = await c.query("select * from deal_briefs where deal_id = $1", [id]);
    const hist = await c.query("select h.*, app.emp_name(h.by_employee) by_name from deal_stage_history h where deal_id = $1 order by at desc", [id]);
    const fups = await c.query("select * from follow_ups where deal_id = $1 order by due_at desc", [id]);
    return { deal, brief: brief.rows[0] ?? {}, history: hist.rows, followUps: fups.rows };
  });
}

export async function listFollowUps(uid: string, status: "open" | "done" = "open") {
  const r = await tx(uid, (c) => c.query(
    `select f.*, c.name client_name, l.id lead_id, app.emp_name(f.owner_id) owner_name, (f.due_at < now() and f.status = 'open') overdue
     from follow_ups f join leads l on l.id = f.lead_id join clients c on c.id = l.client_id
     where f.status = $1 order by f.due_at ${status === "open" ? "asc" : "desc"} limit 300`, [status]));
  return r.rows;
}

export async function listNotifications(uid: string) {
  const r = await tx(uid, (c) => c.query("select * from notifications order by created_at desc limit 100"));
  return r.rows;
}
export async function unreadCount(uid: string) {
  const r = await tx(uid, (c) => c.query("select count(*)::int n from notifications where read_at is null"));
  return r.rows[0].n as number;
}

export async function employeeList(uid: string) {
  const r = await tx(uid, (c) => c.query("select * from app.employee_list()"));
  return r.rows as any[];
}

export async function teleStats(uid: string, emp: string, month: string) {
  return (await tx(uid, (c) => c.query("select * from app.tele_stats($1,$2)", [emp, month]))).rows[0];
}
export async function salesStats(uid: string, emp: string, month: string) {
  return (await tx(uid, (c) => c.query("select * from app.sales_stats($1,$2)", [emp, month]))).rows[0];
}
export async function myOutcomes(uid: string, q?: string | null) {
  return (await tx(uid, (c) => c.query("select * from app.my_lead_outcomes($1)", [q?.trim() || null]))).rows as any[];
}
export async function myProgress(uid: string, emp: string, month: string) {
  return (await tx(uid, (c) => c.query("select * from app.my_progress($1,$2)", [emp, month]))).rows[0] as
    { month_count: number; goal: string | null; handed_off: number; received: number; meetings_completed: number; achievements: { code: string; at: string }[] };
}

/** A tele's handoffs in a date range: which sales each lead went to, who accepted/rejected, with reasons and brief. */
export async function handoffBreakdown(uid: string, emp: string, from: string, to: string) {
  try { return (await tx(uid, (c) => c.query("select lead_id, client_name, business_name, to_name, status, reject_reason, reject_note, accept_reason, brief, handed_at, decided_at from app.handoff_breakdown($1,$2,$3)", [emp, from, to]))).rows as
    { lead_id: string; client_name: string; business_name: string | null; to_name: string | null; status: string; reject_reason: string | null; reject_note: string | null; accept_reason: string | null; brief: string | null; handed_at: string; decided_at: string | null }[]; }
  catch { return []; }
}

/** Role-aware target + progress for the employee's currently-active target range (handed-to-sales for tele, deals for sales). */
export async function perfTarget(uid: string, emp: string) {
  // cast dates to text so they arrive as "YYYY-MM-DD" strings, not JS Date objects
  return (await tx(uid, (c) => c.query(
    "select metric, done, goal, to_char(starts_on,'YYYY-MM-DD') starts_on, to_char(ends_on,'YYYY-MM-DD') ends_on from app.perf_target($1)", [emp]))).rows[0] as
    { metric: "handed_off" | "deals_won"; done: number; goal: string | null; starts_on: string | null; ends_on: string | null };
}
export async function archiveMonths(uid: string, emp: string | null) {
  return (await tx(uid, (c) => c.query("select * from app.archive_months($1)", [emp]))).rows as any[];
}
export async function archiveLeads(uid: string, o: { emp?: string | null; month?: string | null; status?: string | null; page?: number; q?: string | null }) {
  const page = Math.max(1, o.page ?? 1);
  const r = await tx(uid, (c) => c.query("select * from app.archive_leads($1,$2,$3,$4,$5,$6)", [o.emp ?? null, o.month ?? null, o.status ?? null, PAGE_SIZE, (page - 1) * PAGE_SIZE, o.q?.trim() || null]));
  return { rows: r.rows as any[], total: Number(r.rows[0]?.total ?? 0), page };
}
export async function pendingHandoffs(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.pending_handoffs()"))).rows as any[];
}
export async function incomingHandoffs(uid: string) {
  const r = await tx(uid, (c) => c.query(
    `select h.id, h.lead_id, h.handed_at, h.note, cl.name client_name, app.emp_name(h.from_employee_id) from_name
     from lead_handoffs h join leads l on l.id = h.lead_id join clients cl on cl.id = l.client_id
     where h.to_employee_id = $1 and h.status = 'assigned' order by h.handed_at`, [uid]));
  return r.rows as any[];
}

export async function listTargets(uid: string, month: string) {
  const r = await tx(uid, (c) => c.query(
    "select t.*, app.emp_name(t.employee_id) emp_name from targets t where period_month = $1 order by emp_name", [month]));
  return r.rows;
}

export async function duplicateReviews(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.duplicate_review_list()"))).rows as any[];
}

export async function auditList(uid: string, o: { entity?: string; actor?: string; page?: number }) {
  const page = Math.max(1, o.page ?? 1);
  const r = await tx(uid, (c) => c.query(
    `select a.*, app.emp_name(a.actor_id) actor_name, count(*) over()::int total from audit_logs a
     where ($1::text is null or a.entity_type = $1) and ($2::text is null or app.emp_name(a.actor_id) ilike $2)
     order by a.id desc limit ${PAGE_SIZE} offset $3`,
    [o.entity || null, o.actor ? `%${esc(o.actor)}%` : null, (page - 1) * PAGE_SIZE]));
  return { rows: r.rows, total: r.rows[0]?.total ?? 0, page };
}

/** Company dashboard. Every number comes from ONE database function (app.company_overview) — months in company time, hidden leads stated separately. */
export async function companyOverview(uid: string, month: string) {
  return (await tx(uid, (c) => c.query("select app.company_overview($1::date) o", [month]))).rows[0].o as {
    totalLeads: number; hiddenLeads: number; leads: number; leadsHidden: number; handoffs: number; handoffOps: number; pendingDistribution: number;
    meetingsDone: number; meetingsUpcoming: number; meetingsMonth: number; followUpsOpen: number; overdue: number; openReviews: number;
    byStatus: { s: string; n: number }[]; byTemperature: { t: string; n: number }[]; handoffMonth: { s: string; n: number }[]; rejectedWaiting: number;
    bySource: { src: string; n: number }[]; perEmployee: { id: string; full_name: string; role: string; added: number; received: number; active_owned: number; goal: string | null }[] };
}

export async function employeeLinks(uid: string) {
  const r = await tx(uid, (c) => c.query("select * from app.employee_link_counts()"));
  return new Map<string, any>(r.rows.map((x: any) => [x.id, x]));
}
export async function employeeNameHistory(uid: string, id: string) {
  return (await tx(uid, (c) => c.query("select * from app.employee_name_history($1)", [id]))).rows as { at: string; actor_name: string | null; old_name: string; new_name: string }[];
}

export type DailyRow = { emp_id: string; emp_name: string; family: "tele" | "sales"; added: number; contacted: number; handed: number; accepted: number; rejected: number; received: number; meetings_booked: number };
export async function dailyReport(uid: string, day?: string | null) {
  return (await tx(uid, (c) => c.query("select * from app.daily_report($1)", [day || null]))).rows as DailyRow[];
}
export async function hideOverview(uid: string, scope: "day" | "month", year: number, month: number, emp?: string | null) {
  return (await tx(uid, (c) => c.query("select to_char(period,'YYYY-MM-DD') period, total, hidden, rule_active from app.hide_overview($1,$2,$3,$4)", [scope, year, month, emp || null]))).rows as { period: string; total: number; hidden: number; rule_active: boolean }[];
}
export async function hideLog(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.hide_log(100)"))).rows as any[];
}

export async function importBatches(uid: string) { return (await tx(uid, (c) => c.query("select * from app.import_batches_list(50)"))).rows as any[]; }
export async function importBatch(uid: string, id: string) { return (await tx(uid, (c) => c.query("select * from app.import_get($1)", [id]))).rows[0] as any | undefined; }
export async function importRows(uid: string, id: string, status: string | null, page: number, size = 50) {
  const r = await tx(uid, (c) => c.query("select * from app.import_rows_page($1,$2,$3,$4)", [id, status, size, (page - 1) * size]));
  return { rows: r.rows as any[], total: Number(r.rows[0]?.total ?? 0) };
}

// ───── bulk distribution ─────
export async function distCandidates(uid: string) { return (await tx(uid, (c) => c.query("select * from app.dist_candidates()"))).rows as { id: string; full_name: string; open_leads: number }[]; }
export async function distList(uid: string) { return (await tx(uid, (c) => c.query("select * from app.dist_list(100)"))).rows as any[]; }
export async function distGet(uid: string, id: string) { return (await tx(uid, (c) => c.query("select * from app.dist_get($1)", [id]))).rows[0] as any | undefined; }
export async function distBreakdown(uid: string, id: string) { return (await tx(uid, (c) => c.query("select * from app.dist_breakdown($1)", [id]))).rows as any[]; }
export async function distRows(uid: string, id: string, status: string | null, page: number, size = 50) {
  const r = await tx(uid, (c) => c.query("select * from app.dist_rows_page($1,$2,$3,$4)", [id, status, size, (page - 1) * size]));
  return { rows: r.rows as any[], total: Number(r.rows[0]?.total ?? 0) };
}

/** Has this user ever arranged the leads by hand? (then "my order" becomes their default view) */
export async function hasManualOrder(uid: string): Promise<boolean> {
  return tx(uid, async (c) => (await c.query("select app.has_manual_order() as v")).rows[0]?.v === true);
}

/** The newest unread "what's new" notice for the signed-in user (one-time pop-up). */
export async function pendingRelease(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.my_pending_notice()"))).rows[0] as
    { id: string; title: string; body: string | null; link: string | null; sender: string | null; broadcast_id: string | null; allow_reply: boolean } | undefined;
}

// ───────── Phase 2: contracts ─────────
export async function servicesList(uid: string) {
  return (await tx(uid, (c) => c.query("select code, name_ar from services where is_active order by sort, name_ar"))).rows as { code: string; name_ar: string }[];
}
export async function contractList(uid: string, f: { status?: string | null; q?: string | null; page?: number }) {
  const page = Math.max(1, f.page ?? 1), size = 20;
  const rows = (await tx(uid, (c) => c.query("select * from app.contract_list($1,$2,$3,$4)", [f.status || null, f.q?.trim() || null, size, (page - 1) * size]))).rows as any[];
  return { rows, total: Number(rows[0]?.total ?? 0), page };
}
export async function contractGet(uid: string, id: string) {
  return (await tx(uid, (c) => c.query("select app.contract_get($1) j", [id]))).rows[0]?.j as
    { contract: any; items: any[]; installments: any[]; files: any[] } | null;
}
export async function dealContract(uid: string, dealId: string) {
  return (await tx(uid, (c) => c.query("select * from app.deal_contract($1)", [dealId]))).rows[0] as { id: string; contract_no: string; status: string; total_amount: string } | undefined;
}
export async function vatRate(uid: string) {
  return Number((await tx(uid, (c) => c.query("select (value #>> '{}')::numeric v from settings where key = 'vat_rate'"))).rows[0]?.v ?? 0.15);
}
export async function attachmentGet(uid: string, id: string) {
  return (await tx(uid, (c) => c.query("select * from app.attachment_get($1)", [id]))).rows[0] as { filename: string; mime_type: string; content: Buffer } | undefined;
}

// ───────── admin messages to employees ─────────
export async function broadcastReplies(uid: string, id: string) {
  return (await tx(uid, (c) => c.query("select * from app.broadcast_replies($1)", [id]))).rows as { id: string; employee: string; role_name: string; body: string; created_at: string }[];
}
export async function myReplyable(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.my_replyable()"))).rows as { notification_id: string; broadcast_id: string; my_replies: { body: string; at: string }[] }[];
}
export async function broadcastPeople(uid: string, ids: string[]) {
  if (!ids.length) return [] as any[];
  return (await tx(uid, (c) => c.query("select * from app.broadcast_people($1::uuid[])", [ids]))).rows as any[];
}

export async function broadcastList(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.broadcast_list()"))).rows as any[];
}

// ───────── Phase 3: operations queue ─────────
export type OpsRow = { id: string; status: "new" | "assigned"; client_id: string; client_name: string; business_name: string | null; phone: string | null; store_url: string | null;
  contract_id: string; contract_no: string; packages: string[]; start_date: string | null; end_date: string | null; duration_months: number | null; contract_notes: string | null;
  sales_name: string | null; approved_at: string | null; account_manager_id: string | null; account_manager_name: string | null; assigned_at: string | null;
  assigned_by_name: string | null; assign_note: string | null; created_at: string; is_existing: boolean };
export async function opsList(uid: string, status: "new" | "assigned" | null = null) {
  return (await tx(uid, (c) => c.query("select * from app.ops_list($1)", [status]))).rows as OpsRow[];
}
export async function opsAccountManagers(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.ops_account_managers()"))).rows as { id: string; full_name: string; clients: number }[];
}

// ───────── Phase 3: tasks ─────────
export type TaskRow = { id: string; ops_id: string | null;   // null = an individual task, not tied to a client
  client_name: string; business_name: string | null; store_url: string | null; title: string; service_name: string | null; assignee_id: string; assignee_name: string; role_name: string | null;
  priority: string; status: string; start_date: string | null; due_date: string | null; estimated_hours: string | null; minutes: number; running: boolean; late: boolean; revisions: number;
  created_by_name: string | null; account_manager_name: string | null; submitted_at: string | null; created_at: string };
export async function taskList(uid: string, scope: "mine" | "all" = "all", opsId: string | null = null) {
  return (await tx(uid, (c) => c.query("select * from app.task_list($1,$2)", [scope, opsId]))).rows as TaskRow[];
}
export async function taskGet(uid: string, id: string) {
  return (await tx(uid, (c) => c.query("select app.task_get($1) j", [id]))).rows[0]?.j as any | null;
}
export async function taskAssignees(uid: string, solo = false) {
  return (await tx(uid, (c) => c.query(solo ? "select * from app.task_assignees_solo()" : "select * from app.task_assignees()"))).rows as { id: string; full_name: string; role_name: string; open_tasks: number; role_code: string }[];
}

// ───────── Phase 3: onboarding, templates, performance, 360 ─────────
export async function onboardingGet(uid: string, opsId: string) {
  return (await tx(uid, (c) => c.query("select app.onboarding_get($1) j", [opsId]))).rows[0]?.j as { brief: any | null; items: { id: string; label: string; done: boolean; done_at: string | null; done_by: string | null }[]; can_edit: boolean } | null;
}
export type TaskTemplate = { id: string; service_code: string | null; service_name: string | null; title: string; description: string | null; estimated_hours: string | null; is_active: boolean; stage: string | null; role_code: string | null; role_name: string | null; needs_client: boolean; sort: number };
export async function taskTemplates(uid: string, all = false) {
  return (await tx(uid, (c) => c.query("select * from app.task_template_list($1)", [all]))).rows as TaskTemplate[];
}
export async function techPerformance(uid: string, month: string | null) {
  return (await tx(uid, (c) => c.query("select * from app.tech_performance($1)", [month]))).rows as { employee_id: string; full_name: string; role_name: string; assigned: number; approved: number;
    open_now: number; late_now: number; pending_review: number; revisions: number; on_time: number; on_time_base: number; minutes: number; estimated_hours: string }[];
}
export async function client360(uid: string, clientId: string) {
  return (await tx(uid, (c) => c.query("select app.client_360($1) j", [clientId]))).rows[0]?.j as any | null;
}
export type OpsStep = { template_id: string; service_name: string; stage: string | null; title: string; description: string | null; role_code: string | null; role_name: string | null;
  needs_client: boolean; estimated_hours: string | null; task_id: string | null; task_status: string | null; assignee_name: string | null };
export async function opsSteps(uid: string, opsId: string) {
  return (await tx(uid, (c) => c.query("select * from app.ops_steps($1)", [opsId]))).rows as OpsStep[];
}
export async function opsPackages(uid: string, opsId: string) {
  return ((await tx(uid, (c) => c.query("select app.ops_packages($1) p", [opsId]))).rows[0]?.p ?? []) as string[];
}

// ───────── Finance Manager dashboard ─────────
export async function financeDashboard(uid: string, from: string | null, to: string | null) {
  return (await tx(uid, (c) => c.query("select app.finance_dashboard($1,$2) j", [from, to]))).rows[0].j as any;
}
export type FinContract = { id: string; contract_no: string; client_name: string; business_name: string | null; phone: string | null; sales_name: string | null; tele_name: string | null;
  status: string; total_amount: string; packages: string | null; created_at: string; updated_at: string; submitted_at: string | null; approved_at: string | null; start_date: string | null; end_date: string | null; total: string };
export async function financeContracts(uid: string, f: { q?: string; status?: string; emp?: string; from?: string; to?: string; limit?: number; offset?: number }) {
  return (await tx(uid, (c) => c.query("select * from app.finance_contracts($1,$2,$3,$4,$5,$6,$7)",
    [f.q || null, f.status || null, f.emp || null, f.from || null, f.to || null, f.limit ?? 15, f.offset ?? 0]))).rows as FinContract[];
}
export async function financeEmployees(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.finance_employees()"))).rows as { id: string; full_name: string; role_name: string }[];
}
export type FinClient = { contract_id: string; contract_no: string; client_name: string; business_name: string | null; status: string; packages: string | null; total_amount: string;
  start_date: string | null; end_date: string | null; days_total: number | null; days_left: number | null; inst_count: number; due_so_far: string; remaining: string;
  next_due: string | null; next_amount: string | null; last_due: string | null; schedule: { seq: number; kind: string; due_date: string; amount: string; due: boolean }[]; paid: string; overdue: string; pending_payments: number };
export async function financeClients(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.finance_clients()"))).rows as FinClient[];
}
export type Payment = { id: string; installment_seq: number | null; amount: string; paid_at: string; method: string; reference: string | null; note: string | null; receipt_id: string | null;
  receipt_name: string | null; status: "pending" | "verified" | "rejected"; recorded_by: string; recorded_at: string; verified_by: string | null; verified_at: string | null; reject_reason: string | null };
export async function paymentList(uid: string, contractId: string) {
  return (await tx(uid, (c) => c.query("select * from app.payment_list($1)", [contractId]))).rows as Payment[];
}
export async function adminAttention(uid: string) {
  return (await tx(uid, (c) => c.query("select app.admin_attention() j"))).rows[0].j as any;
}
export async function broadcastRecipients(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.broadcast_recipients()"))).rows as { id: string; full_name: string; role_name: string }[];
}

// ───────── daily reports (technical team) ─────────
export async function dailyReports(uid: string, from: string | null, to: string | null, emp: string | null) {
  return (await tx(uid, (c) => c.query("select id, employee_id, full_name, role_name, report_date::text report_date, body, links, created_at, updated_at from app.daily_report_list($1,$2,$3)", [from, to, emp]))).rows;
}
export async function dailyReportTeam(uid: string, day: string | null) {
  return (await tx(uid, (c) => c.query("select * from app.daily_report_team($1)", [day]))).rows;
}
export async function dailyReportMyTasks(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.daily_report_my_tasks()"))).rows;
}

export async function opsClientGet(uid: string, ops: string) {
  try { return (await tx(uid, (c) => c.query("select app.ops_client_get($1) r", [ops]))).rows[0].r as { name: string; business_name: string | null; contact_person: string | null; city: string | null; phone: string | null; alt_phone: string | null; whatsapp: string | null; stores: string[]; start_date: string | null; end_date: string | null; has_contract: boolean }; }
  catch { return null; }
}

// ───────── Client Portal (staff side) ─────────
export async function portalStaffGet(uid: string, ops: string) {
  return (await tx(uid, (c) => c.query("select app.portal_staff_get($1) j", [ops]))).rows[0]?.j as any | null;
}
export async function portalStageDefaults(uid: string) {
  return (await tx(uid, (c) => c.query("select * from app.portal_stage_defaults_list()"))).rows as { id: string; name: string; sort: number; is_active: boolean }[];
}

export async function opsContractFiles(uid: string, ops: string) {
  try { return (await tx(uid, (c) => c.query("select * from app.ops_contract_files($1)", [ops]))).rows as { id: string; filename: string; size_bytes: number; by_name: string | null; created_at: string; can_delete: boolean }[]; }
  catch { return []; }
}

export async function opsPeriods(uid: string, ops: string) {
  try { return (await tx(uid, (c) => c.query("select id, to_char(start_date,'YYYY-MM-DD') start_date, to_char(end_date,'YYYY-MM-DD') end_date, note, coalesce(packages,'{}') packages, by_name, created_at from app.ops_periods($1)", [ops]))).rows as
    { id: string; start_date: string; end_date: string | null; note: string | null; packages: string[]; by_name: string | null; created_at: string }[]; }
  catch { return []; }
}
