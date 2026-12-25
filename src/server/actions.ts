"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { tx } from "@/lib/db";
import { can, currentTokenHash, ensureEnrollment, hashPassword, login, logout, requireSession, validatePasswordStrength, verifyMfa, verifyPassword, getSession } from "@/lib/auth";
import { mapError } from "@/lib/errors";
import { normalizeStoreUrl, parsePhoneAny } from "@/lib/normalize";
import { parseLocal } from "@/lib/format";
import { FIELDS, buildRows, type Mapping } from "@/lib/import-parse";
import type { FormState } from "@/lib/form";
import { ACHIEVEMENT, NEEDS_FOLLOWUP, encourage, nextMilestone } from "@/lib/labels";
import { MARK_COLS, MARK_KEYS } from "@/lib/marks";

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const SECRET = /^(password|old|new|confirm)$/;
const vals = (fd: FormData) => Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !SECRET.test(k)).map(([k, v]) => [k, String(v)]));
const fail = (e: unknown, fd?: FormData): FormState => ({ error: mapError(e), values: fd ? vals(fd) : undefined });

// ───────── session ─────────
export async function loginAction(_: FormState, fd: FormData): Promise<FormState> {
  const email = s(fd, "email"), password = String(fd.get("password") ?? "");
  if (!email || !password) return { values: vals(fd), error: "أدخل البريد الإلكتروني وكلمة المرور" };
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  const r = await login(email, password, ip, h.get("user-agent") ?? "");
  if (r.error) return { error: r.error, values: { email } };
  redirect("/");
}
export async function logoutAction() { await logout(); redirect("/login"); }

export async function mfaAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await getSession();
  if (!sess) redirect("/login");
  const ok = await verifyMfa(sess, s(fd, "code"));
  if (!ok) return { values: vals(fd), error: "الرمز غير صحيح أو منتهي" };
  redirect("/");
}
export async function mfaEnroll() { const sess = await getSession(); if (!sess) redirect("/login"); return ensureEnrollment(sess); }

export async function changePasswordAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession({ allowPasswordChange: true });
  const oldPw = String(fd.get("old") ?? ""), n1 = String(fd.get("new") ?? ""), n2 = String(fd.get("confirm") ?? "");
  if (n1 !== n2) return { values: vals(fd), error: "كلمتا المرور غير متطابقتين" };
  const weak = validatePasswordStrength(n1); if (weak) return { values: vals(fd), error: weak };
  if (n1 === oldPw) return { values: vals(fd), error: "اختر كلمة مرور مختلفة عن الحالية" };
  const cur = (await tx(sess.userId, (c) => c.query("select app.own_password_hash() h"))).rows[0].h;
  if (!(await verifyPassword(cur, oldPw))) return { values: vals(fd), error: "كلمة المرور الحالية غير صحيحة" };
  const newHash = await hashPassword(n1), keep = await currentTokenHash();
  await tx(sess.userId, (c) => c.query("select app.set_own_password($1,$2)", [newHash, keep]));
  redirect("/");
}

// ───────── leads ─────────
const leadSchema = z.object({
  name: z.string().max(200), source: z.string().min(1, "اختر مصدر العميل"),
});

function buildContactPayload(fd: FormData): { error?: string; payload?: any } {
  const identifiers: any[] = [], contacts: any[] = [], stores: any[] = [];
  const seen = new Set<string>();
  for (const [field, label] of [["phone", "mobile"], ["alt_phone", "alt_mobile"], ["whatsapp", "whatsapp"]] as const) {
    const raw = s(fd, field); if (!raw) continue;
    const pp = parsePhoneAny(raw);
    if (!pp.value) return { error: `رقم غير صالح (يجب أن يكون من 6 إلى 15 رقمًا): ${raw}` };
    if (seen.has(pp.value)) continue; seen.add(pp.value);
    identifiers.push({ kind: "phone", value: pp.value, label });
    contacts.push({ label, phone: pp.value, is_primary: label === "mobile", phone_raw: raw, phone_country: pp.country });
  }
  const urls = s(fd, "store_url").split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
  for (const u of urls) {
    const k = normalizeStoreUrl(u);
    if (!k) return { error: `رابط غير صالح: ${u}` };
    if (seen.has("s:" + k.key)) continue; seen.add("s:" + k.key);
    identifiers.push({ kind: "store", value: k.key, label: "store" }); stores.push({ url_raw: k.raw, url_key: k.key });
  }
  return { payload: { identifiers, contacts, stores } };
}

export async function createLeadAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const legacy = s(fd, "mode") === "existing";
  const p = leadSchema.safeParse({ name: s(fd, "name"), source: legacy ? "legacy" : s(fd, "source") });
  if (!p.success) return { error: p.error.issues[0].message, values: vals(fd) };
  if (!s(fd, "phone")) return { error: "رقم الجوال مطلوب", values: vals(fd) };
  const cp = buildContactPayload(fd);
  if (cp.error) return { error: cp.error, values: vals(fd) };
  const status = s(fd, "lead_status") || "New Lead";
  const next = parseLocal(s(fd, "next_followup"));
  if (NEEDS_FOLLOWUP.includes(status) && (!next || !s(fd, "followup_reason")))
    return { error: "حدد موعد المتابعة وسببها لهذه الحالة", values: vals(fd) };
  const rid = s(fd, "request_id");
  const payload = {
    mode: legacy ? "existing" : "lead", lead_temperature: ["cold", "warm", "hot"].includes(s(fd, "lead_temperature")) ? s(fd, "lead_temperature") : null, request_id: /^[0-9a-f-]{36}$/i.test(rid) ? rid : null,
    name: s(fd, "name"), business_name: s(fd, "business_name"), industry: s(fd, "industry"),
    country: s(fd, "country") || "SA", city: s(fd, "city"), contact_person: s(fd, "contact_person"), source: s(fd, "source"),
    required_services: fd.getAll("services").map(String), lead_status: status, call_notes: s(fd, "call_notes"),
    next_followup_at: next, followup_reason: s(fd, "followup_reason"), ...cp.payload,
    packages: legacy ? fd.getAll("packages").map(String).filter((x) => /^[a-z0-9_]{2,40}$/.test(x)) : [],
  };
  let res: any;
  try { res = (await tx(sess.userId, (c) => c.query("select app.register_lead($1::jsonb) r", [JSON.stringify(payload)]))).rows[0].r; }
  catch (e) { return fail(e, fd); }
  if (res.status === "duplicate") {
    return { values: vals(fd), dup: { existing_name: res.existing_name, existing_status: res.existing_status, existing_added_at: res.existing_added_at, owner_name: res.owner_name, existing_client_id: res.existing_client_id, matched_kinds: res.matched_kinds, ambiguous: res.ambiguous,
      attempted: { name: s(fd, "name"), business_name: s(fd, "business_name"), phone: s(fd, "phone"), store: s(fd, "store_url") } } };
  }
  if (res.status === "ops_exists") return { values: vals(fd), error: `العميل ده${res.existing_name ? ` «${res.existing_name}»` : ""} موجود بالفعل عند التيم التقني (في «العملاء المعتمدين»).` };
  revalidatePath("/leads");
  if (legacy) redirect(res.matched ? `/operations?added=1&owner=${encodeURIComponent(res.owner_name ?? "")}` : "/operations?added=1");
  if (s(fd, "intent") === "open") redirect(`/leads/${res.lead_id}`);
  const count: number = res.month_count ?? 0, goal: number | null = res.goal == null ? null : Number(res.goal), ach: string[] = res.new_achievements ?? [];
  const e = encourage(count, goal, ach);
  return { ok: `تم حفظ «${s(fd, "name")}»`, toast: { ...e, count, goal, next: nextMilestone(count), achievements: ach.map((c) => ACHIEVEMENT[c] ?? c) } };
}

export async function requestReviewAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  try {
    await tx(sess.userId, (c) => c.query("select app.request_ownership_review($1,$2,$3::jsonb)",
      [s(fd, "existing_client_id"), s(fd, "reason"), s(fd, "attempted") || "{}"]));
  } catch (e) { return fail(e, fd); }
  return { ok: "تم إرسال طلب مراجعة الملكية للمدير" };
}

export async function logCallAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "lead_id"), status = s(fd, "status"), note = s(fd, "note");
  const next = parseLocal(s(fd, "next_followup")), why = s(fd, "followup_reason");
  if (!note) return { error: "اكتب ملاحظات المكالمة", values: vals(fd) };
  if (NEEDS_FOLLOWUP.includes(status) && (!next || !why)) return { error: "حدد موعد المتابعة وسببها لهذه الحالة", values: vals(fd) };
  if (next && !why) return { error: "اكتب سبب المتابعة", values: vals(fd) };
  try {
    await tx(sess.userId, async (c) => {
      const cur = (await c.query("select lead_status from leads where id = $1", [id])).rows[0];
      if (!cur) throw new Error("no access");
      await c.query("insert into lead_activities(lead_id, kind, status_from, status_to, note, created_by) values ($1,'call',$2,$3,$4,$5)",
        [id, cur.lead_status, status || cur.lead_status, note, sess.userId]);
      await c.query("update follow_ups set status = 'done', completed_at = now() where lead_id = $1 and status = 'open' and owner_id = $2", [id, sess.userId]);
      await c.query("update leads set lead_status = $2, last_contact_at = now(), updated_by = $3, next_followup_at = $4, sales_brief = coalesce($5, sales_brief) where id = $1",
        [id, status || cur.lead_status, sess.userId, next, s(fd, "sales_brief") || null]);
      await c.query("select app.add_lead_note($1,$2,'call')", [id, note]);   // kept in the notes history, never overwrites an older note
      if (next) await c.query("insert into follow_ups(lead_id, owner_id, due_at, reason, created_by) values ($1,$2,$3,$4,$2)", [id, sess.userId, next, why]);
    });
  } catch (e) { return fail(e, fd); }
  revalidatePath(`/leads/${id}`);
  return { ok: "تم تسجيل المكالمة" };
}

export async function updateClientAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  try {
    const r = await tx(sess.userId, (c) => c.query(
      "update clients set name=$2, business_name=$3, industry=$4, city=$5, contact_person=$6 where id=$1",
      [s(fd, "client_id"), s(fd, "name"), s(fd, "business_name") || null, s(fd, "industry") || null, s(fd, "city") || null, s(fd, "contact_person") || null]));
    if (!r.rowCount) return { values: vals(fd), error: "غير مصرح لك بتعديل هذا العميل" };
  } catch (e) { return fail(e, fd); }
  revalidatePath(`/leads/${s(fd, "lead_id")}`);
  return { ok: "تم حفظ البيانات" };
}

export async function updateContactsAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  if (!s(fd, "phone")) return { values: vals(fd), error: "رقم الجوال مطلوب" };
  const cp = buildContactPayload(fd);
  if (cp.error) return { values: vals(fd), error: cp.error };
  try {
    const r = (await tx(sess.userId, (c) => c.query("select app.update_client_contacts($1,$2::jsonb) r", [s(fd, "client_id"), JSON.stringify(cp.payload)]))).rows[0].r;
    if (r.status === "duplicate") return { values: vals(fd), error: `أحد الأرقام أو الروابط مسجل لدى ${r.owner_name ?? "موظف آخر"}. لم يتم الحفظ.` };
  } catch (e) { return fail(e, fd); }
  revalidatePath(`/leads/${s(fd, "lead_id")}`);
  return { ok: "تم حفظ بيانات التواصل" };
}

export async function transferLeadAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  try { await tx(sess.userId, (c) => c.query("select app.transfer_lead($1,$2,$3,$4)", [s(fd, "lead_id"), s(fd, "to"), s(fd, "kind"), s(fd, "reason")])); }
  catch (e) { return fail(e, fd); }
  revalidatePath(`/leads/${s(fd, "lead_id")}`);
  return { ok: "تم نقل الملكية وتسجيلها في السجل" };
}

export async function resolveReviewAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  try { await tx(sess.userId, (c) => c.query("select app.resolve_duplicate_review($1,$2,$3)", [s(fd, "id"), s(fd, "decision"), s(fd, "note")])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/duplicates");
  return { ok: "تم تسجيل القرار" };
}

export async function correctAttributionAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  try { await tx(sess.userId, (c) => c.query("select app.correct_attribution($1,$2,$3,$4)",
    [s(fd, "client_id"), s(fd, "source") || null, s(fd, "creator") || null, s(fd, "reason")])); }
  catch (e) { return fail(e, fd); }
  revalidatePath(`/leads/${s(fd, "lead_id")}`);
  return { ok: "تم تصحيح المصدر وتسجيله في سجل التدقيق" };
}

// ───────── meetings (managed by Sales) ─────────
/** After a successful meeting action: go back to where the user was, with a confirmation banner (the dialog may have disappeared). */
function flashBack(fd: FormData, key: string, fallback: string): never {
  const back = s(fd, "return_to");
  const target = back.startsWith("/") && !back.startsWith("//") ? back : fallback;
  redirect(`${target}${target.includes("?") ? "&" : "?"}ok=${key}`);
}
const LINK_RE = /^https?:\/\/[^\s]+\.[^\s]+$/i;
const linkError = (u: string) => (u && (u.length > 500 || !LINK_RE.test(u)) ? "رابط الاجتماع غير صالح. يجب أن يبدأ بـ https:// ويكون رابطًا كاملًا" : null);

export async function bookMeetingAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const at = parseLocal(s(fd, "at"));
  if (!at) return { error: "حدد تاريخ ووقت الاجتماع بشكل صحيح", values: vals(fd) };
  if (new Date(at).getTime() <= Date.now()) return { error: "يجب أن يكون موعد الاجتماع في المستقبل", values: vals(fd) };
  const url = s(fd, "url"), le = linkError(url);
  if (le) return { error: le, values: vals(fd) };
  const rid = s(fd, "request_id");
  try {
    await tx(sess.userId, (c) => c.query("select app.book_meeting($1,$2,$3,$4,$5,$6,$7)",
      [s(fd, "lead_id"), at, s(fd, "title") || null, s(fd, "type") || "online", url || null, s(fd, "notes") || null, /^[0-9a-f-]{36}$/i.test(rid) ? rid : null]));
  } catch (e) { return fail(e, fd); }
  revalidatePath(`/leads/${s(fd, "lead_id")}`); revalidatePath("/meetings"); revalidatePath("/");
  flashBack(fd, "meeting_booked", `/leads/${s(fd, "lead_id")}`);
}

export async function updateMeetingAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const at = parseLocal(s(fd, "at"));
  if (!at) return { values: vals(fd), error: "حدد تاريخ ووقت الاجتماع بشكل صحيح" };
  const url = s(fd, "url"), le = linkError(url);
  if (le) return { values: vals(fd), error: le };
  try {
    await tx(sess.userId, (c) => c.query("select app.update_meeting($1,$2,$3,$4,$5,$6,$7)",
      [s(fd, "meeting_id"), s(fd, "title") || null, at, s(fd, "type") || null, url || null, s(fd, "notes") || null, s(fd, "reason") || null]));
  } catch (e) { return fail(e, fd); }
  revalidatePath("/meetings"); revalidatePath("/");
  flashBack(fd, "meeting_updated", "/meetings");
}

export async function completeMeetingAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const next = parseLocal(s(fd, "next_at"));
  if (s(fd, "next_at") && !next) return { values: vals(fd), error: "موعد الخطوة التالية غير صحيح" };
  try {
    await tx(sess.userId, (c) => c.query("select app.complete_meeting($1,$2,$3,$4,$5)",
      [s(fd, "meeting_id"), s(fd, "outcome") || null, s(fd, "notes") || null, s(fd, "next_step") || null, next]));
  } catch (e) { return fail(e, fd); }
  revalidatePath("/meetings"); revalidatePath("/"); revalidatePath("/follow-ups");
  flashBack(fd, "meeting_result", "/meetings?tab=done");
}

/** confirm / cancel (reason required) / no_show / reassign */
export async function meetingAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  try {
    await tx(sess.userId, (c) => c.query("select app.set_meeting_status($1,$2,$3,null,$4)",
      [s(fd, "meeting_id"), s(fd, "action"), s(fd, "reason") || null, s(fd, "rep") || null]));
  } catch (e) { return fail(e, fd); }
  revalidatePath("/meetings"); revalidatePath("/");
  flashBack(fd, ({ confirm: "meeting_confirmed", cancel: "meeting_cancelled", no_show: "meeting_noshow", reassign: "meeting_reassigned" } as Record<string, string>)[s(fd, "action")] ?? "meeting_updated", "/meetings");
}

// ───────── deals ─────────
export async function moveDealAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  try { await tx(sess.userId, (c) => c.query("select app.move_deal_stage($1,$2,$3,$4,$5)",
    [s(fd, "deal_id"), s(fd, "to"), s(fd, "reason") || null, parseLocal(s(fd, "followup_at")), s(fd, "followup_reason") || null])); }
  catch (e) { return fail(e, fd); }
  revalidatePath(`/deals/${s(fd, "deal_id")}`); revalidatePath("/pipeline");
  return { ok: "تم تحديث مرحلة الصفقة" };
}

export async function saveBriefAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "deal_id");
  const budget = s(fd, "expected_budget"), prob = s(fd, "win_probability"), val = s(fd, "expected_value");
  if (prob && (Number(prob) < 0 || Number(prob) > 100 || isNaN(Number(prob)))) return { values: vals(fd), error: "نسبة الاحتمال بين 0 و100" };
  try {
    await tx(sess.userId, async (c) => {
      const r = await c.query(
        `update deal_briefs set business_type=$2, store_url=$3, marketing_goals=$4, current_problems=$5, competitors=$6, expected_budget=$7,
           required_services=$8, proposed_packages=$9, meeting_notes=$10, expected_decision=$11, updated_by=$12, updated_at=now() where deal_id=$1`,
        [id, s(fd, "business_type") || null, s(fd, "store_url") || null, s(fd, "marketing_goals") || null, s(fd, "current_problems") || null,
         s(fd, "competitors") || null, budget ? Number(budget) : null, fd.getAll("services").map(String), s(fd, "proposed_packages") || null,
         s(fd, "meeting_notes") || null, s(fd, "expected_decision") || null, sess.userId]);
      if (!r.rowCount) throw new Error("no access");
      await c.query("update deals set win_probability=$2, expected_value=$3 where id=$1", [id, prob ? Number(prob) : null, val ? Number(val) : null]);
    });
  } catch (e) { return fail(e, fd); }
  revalidatePath(`/deals/${id}`);
  return { ok: "تم حفظ البريف" };
}

export async function completeFollowUpAction(fd: FormData) {
  const sess = await requireSession();
  await tx(sess.userId, (c) => c.query("update follow_ups set status='done', completed_at=now() where id=$1 and status='open'", [s(fd, "id")]));
  revalidatePath("/follow-ups"); revalidatePath("/");
}

// ───────── targets & notifications ─────────
export async function setTargetAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const v = Number(s(fd, "value"));
  if (!(v >= 0)) return { values: vals(fd), error: "قيمة التارجت غير صالحة" };
  const starts = s(fd, "starts_on"), ends = s(fd, "ends_on");
  if (!starts || !ends) return { values: vals(fd), error: "حدّد تاريخ البداية والنهاية" };
  if (ends < starts) return { values: vals(fd), error: "تاريخ النهاية لازم يكون بعد البداية" };
  const employees = fd.getAll("employees").map(String).filter(Boolean);
  if (employees.length === 0) return { values: vals(fd), error: "اختر موظفًا واحدًا على الأقل" };
  let n = 0;
  try {
    await tx(sess.userId, async (c) => {
      // role comes from employee_list (a safe view), not a direct users read; metric follows the role
      const emps = (await c.query("select id, role_code from app.employee_list()")).rows as { id: string; role_code: string }[];
      const roleById = new Map(emps.map((e) => [e.id, e.role_code]));
      for (const emp of employees) {
        const role = roleById.get(emp);
        if (role !== "tele_sales" && role !== "sales_rep") continue;
        const metric = role === "sales_rep" ? "deals_won" : "handed_off";
        await c.query(
          `insert into targets(employee_id, period_month, metric, target_value, set_by, starts_on, ends_on)
             values ($1, date_trunc('month',$5::date), $2, $3, $4, $5, $6)
           on conflict (employee_id, metric, starts_on)
             do update set target_value = excluded.target_value, ends_on = excluded.ends_on, set_by = excluded.set_by, period_month = excluded.period_month`,
          [emp, metric, v, sess.userId, starts, ends]);
        n++;
      }
    });
  } catch (e) { return fail(e, fd); }
  revalidatePath("/targets");
  return { ok: n === 1 ? "تم حفظ التارجت" : `تم حفظ التارجت لـ ${n} موظفين` };
}

export async function deleteTargetAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const emp = s(fd, "employee"), starts = s(fd, "starts_on");
  if (!emp || !starts) return { error: "بيانات ناقصة" };
  try {
    await tx(sess.userId, async (c) => {
      const emps = (await c.query("select id, role_code from app.employee_list()")).rows as { id: string; role_code: string }[];
      const role = new Map(emps.map((e) => [e.id, e.role_code])).get(emp);
      if (role !== "tele_sales" && role !== "sales_rep") return;
      const metric = role === "sales_rep" ? "deals_won" : "handed_off";
      await c.query("delete from targets where employee_id = $1 and metric = $2 and starts_on = $3", [emp, metric, starts]);
    });
  } catch (e) { return fail(e, fd); }
  revalidatePath("/targets");
  return { ok: "تم حذف التارجت" };
}

export async function markNotificationsReadAction() {
  const sess = await requireSession();
  await tx(sess.userId, (c) => c.query("update notifications set read_at = now() where read_at is null"));
  revalidatePath("/notifications");
}

// ───────── employees (Super Admin) ─────────
export async function createEmployeeAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  if (!can(sess, "employees.manage")) return { values: vals(fd), error: "غير مصرح" };
  const email = z.string().email().safeParse(s(fd, "email"));
  if (!email.success) return { error: "بريد إلكتروني غير صالح", values: vals(fd) };
  if (!s(fd, "full_name")) return { error: "اسم الموظف مطلوب", values: vals(fd) };
  const pw = String(fd.get("password") ?? "");
  const weak = validatePasswordStrength(pw); if (weak) return { error: weak, values: vals(fd) };
  try {
    await tx(sess.userId, async (c) => c.query("select app.create_employee($1::jsonb)", [JSON.stringify({
      email: email.data, password_hash: await hashPassword(pw), role_code: s(fd, "role"), full_name: s(fd, "full_name"),
      phone: s(fd, "phone"), job_title: s(fd, "job_title"), manager_id: s(fd, "manager") })]));
  } catch (e) { return fail(e, fd); }
  revalidatePath("/employees");
  return { ok: "تم إنشاء الحساب. سيُطلب من الموظف تغيير كلمة المرور عند أول دخول." };
}
export async function setActiveAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  try { await tx(sess.userId, (c) => c.query("select app.set_employee_active($1,$2,$3)", [s(fd, "id"), s(fd, "active") === "1", s(fd, "reason")])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/employees");
  return { ok: "تم التحديث" };
}
export async function renameEmployeeAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  try { await tx(sess.userId, (c) => c.query("select app.rename_employee($1,$2)", [s(fd, "id"), s(fd, "full_name")])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/employees");
  return { ok: "تم تعديل الاسم، وهو يظهر الآن في كل مكان مع بقاء كل البيانات والسجل" };
}
export async function reassignEmployeeAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  if (s(fd, "confirm") !== "1") return { values: vals(fd), error: "أكّد النقل أولًا" };
  let r: any;
  try { r = (await tx(sess.userId, (c) => c.query("select app.reassign_employee($1,$2,$3) r", [s(fd, "id"), s(fd, "to"), s(fd, "reason")]))).rows[0].r; }
  catch (e) { return fail(e, fd); }
  revalidatePath("/employees");
  return { ok: `تم النقل: ${r.leads_owner + r.leads_sales} عميل، ${r.followups} متابعة، ${r.meetings} اجتماع، ${r.deals} صفقة، ${r.handoffs} قرار معلّق` };
}
export async function resetPasswordAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const pw = String(fd.get("password") ?? "");
  const weak = validatePasswordStrength(pw); if (weak) return { values: vals(fd), error: weak };
  try { const h = await hashPassword(pw); await tx(sess.userId, (c) => c.query("select app.admin_set_password($1,$2)", [s(fd, "id"), h])); }
  catch (e) { return fail(e, fd); }
  return { ok: "تم تعيين كلمة مرور جديدة وإغلاق جلسات الموظف" };
}
export async function setManagerAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  try { await tx(sess.userId, (c) => c.query("select app.set_manager($1,$2)", [s(fd, "id"), s(fd, "manager") || null])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/employees");
  return { ok: "تم تحديث الفريق" };
}

// ───────── hand-off to Sales ─────────
export async function handoffAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const to = s(fd, "to");
  try { await tx(sess.userId, (c) => c.query("select app.handoff_lead($1,$2,$3,$4)", [s(fd, "lead_id"), to === "" || to === "admin" ? null : to, s(fd, "note") || null, s(fd, "status") || null])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/leads"); revalidatePath("/");
  redirect("/leads?handed=1");
}
export async function assignHandoffAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  try { await tx(sess.userId, (c) => c.query("select app.assign_handoff($1,$2)", [s(fd, "id"), s(fd, "to")])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/distribution");
  return { ok: "تم توزيع العميل وإشعار الموظف المستلم" };
}
export async function acceptHandoffAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const brief = s(fd, "brief");
  if (!brief) return { values: vals(fd), error: "اكتب بريف عن العميل قبل القبول" };
  try { await tx(sess.userId, (c) => c.query("select app.accept_handoff($1,$2,$3)", [s(fd, "lead_id"), s(fd, "reason") || null, brief])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/assigned"); revalidatePath("/"); revalidatePath(`/leads/${s(fd, "lead_id")}`);
  redirect("/assigned?tab=accepted&ok=accepted");
}
export async function rejectHandoffAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const reason = s(fd, "reason"), note = s(fd, "note");
  if (!reason && !note) return { values: vals(fd), error: "اختر سببًا للرفض أو اكتب ملاحظة" };
  if (reason === "other" && !note) return { values: vals(fd), error: "اكتب ملاحظة توضح سبب الرفض" };
  try { await tx(sess.userId, (c) => c.query("select app.reject_handoff($1,$2,$3)", [s(fd, "lead_id"), reason || null, note || null])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/assigned"); revalidatePath("/");
  redirect("/assigned?tab=rejected&ok=rejected");
}
export async function setSalesNoteAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "lead_id");
  if (!UUID.test(id)) return { error: "عميل غير صالح" };
  try { await tx(sess.userId, (c) => c.query("select app.set_sales_note($1,$2)", [id, s(fd, "note") || null])); }
  catch (e) { return fail(e, fd); }
  revalidatePath(`/leads/${id}`);
  return { ok: "تم حفظ بريف السيلز" };
}
export async function setTemperatureAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const t = s(fd, "temperature");
  if (t && !["cold", "warm", "hot"].includes(t)) return { values: vals(fd), error: "قيمة غير صالحة" };
  try {
    const r = await tx(sess.userId, (c) => c.query("update leads set lead_temperature = $2, updated_by = $3 where id = $1", [s(fd, "lead_id"), t || null, sess.userId]));
    if (!r.rowCount) return { values: vals(fd), error: "غير مصرح لك بتعديل هذا العميل" };
  } catch (e) { return fail(e, fd); }
  revalidatePath(`/leads/${s(fd, "lead_id")}`); revalidatePath("/leads");
  return { ok: "تم حفظ درجة التواصل" };
}

/** Rename the client from the leads table. The database decides who may (anyone who can edit leads and sees this client). */
export async function renameClientAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "lead_id"), name = s(fd, "name").slice(0, 200);
  if (!/^[0-9a-f-]{36}$/.test(id)) return { error: "عميل غير صالح" };
  if (!name) return { error: "اكتب اسم العميل", values: vals(fd) };
  try {
    const r = await tx(sess.userId, (c) => c.query("update clients set name = $2 where id = (select client_id from leads where id = $1)", [id, name]));
    if (!r.rowCount) return { error: "مش مسموح لك تعدّل العميل ده", values: vals(fd) };
  } catch (e) { return fail(e, fd); }
  revalidatePath("/leads"); revalidatePath(`/leads/${id}`);
  return { ok: "تم حفظ الاسم" };
}

/** Quick edit from the leads table: status, temperature, notes and (optionally) the next follow-up. Permissions are enforced by the database. */
const EDITABLE_STATUS = ["New Lead", "Contacted", "No Answer", "Interested", "Not Interested", "Follow-up Required", "Qualified Lead", "Invalid Contact"];
export async function quickEditAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "lead_id"), status = s(fd, "status"), temp = s(fd, "temperature"), notes = s(fd, "notes");
  const next = parseLocal(s(fd, "next_followup")), why = s(fd, "followup_reason");
  if (!/^[0-9a-f-]{36}$/.test(id)) return { error: "عميل غير صالح", values: vals(fd) };
  if (status && !EDITABLE_STATUS.includes(status)) return { error: "لا يمكن اختيار هذه الحالة من هنا", values: vals(fd) };
  if (temp && !["cold", "warm", "hot"].includes(temp)) return { error: "درجة غير صالحة", values: vals(fd) };
  if (notes.length > 4000) return { error: "الملاحظات طويلة جدًا (الحد 4000 حرف)", values: vals(fd) };
  if (s(fd, "next_followup") && !next) return { error: "موعد المتابعة غير صالح", values: vals(fd) };
  if (NEEDS_FOLLOWUP.includes(status) && (!next || !why)) return { error: "حدد موعد المتابعة وسببها لهذه الحالة", values: vals(fd) };
  if (next && !why) return { error: "اكتب سبب المتابعة", values: vals(fd) };
  try {
    await tx(sess.userId, async (c) => {
      const cur = (await c.query("select lead_status, lead_temperature, call_notes, handed_off_at from leads where id = $1", [id])).rows[0];
      if (!cur) throw new Error("no access");
      if (["Pending Sales Review", "Accepted by Sales", "Meeting Scheduled", "Meeting Completed"].includes(cur.lead_status) && status && status !== cur.lead_status)
        throw new Error("status is managed by the Sales workflow");
      const newStatus = status || cur.lead_status;
      // «الداتا الجديدة» does not show the old temperature, so an empty choice there means "leave it", not "clear it"
      const newTemp = temp || (s(fd, "fresh") === "1" ? cur.lead_temperature : null);
      const r = await c.query("update leads set lead_status = $2, lead_temperature = $3, updated_by = $4 where id = $1",
        [id, newStatus, newTemp, sess.userId]);
      // "has WhatsApp?" — optional; only touched when the field was in the form (yes / no / not known)
      if (fd.has("whatsapp")) {
        const w = s(fd, "whatsapp");
        await c.query("update leads set has_whatsapp = $2 where id = $1 and has_whatsapp is distinct from $2", [id, w === "yes" ? true : w === "no" ? false : null]);
      }
      if (!r.rowCount) throw new Error("no access");
      // the client's name, from the same dialog (empty = keep the current name)
      const newName = s(fd, "name").slice(0, 200);
      if (newName) await c.query("update clients set name = $2 where id = (select client_id from leads where id = $1) and name is distinct from $2", [id, newName]);
      // "notes" is a NEW note: added to the history; the older notes stay as they are
      if (notes) await c.query("select app.add_lead_note($1,$2,'note')", [id, notes]);
      if (newStatus !== cur.lead_status)
        await c.query("insert into lead_activities(lead_id, kind, status_from, status_to, note, created_by) values ($1,'status_change',$2,$3,'تعديل من جدول العملاء',$4)", [id, cur.lead_status, newStatus, sess.userId]);
      if (notes && notes !== (cur.call_notes ?? ""))
        await c.query("insert into lead_activities(lead_id, kind, note, created_by) values ($1,'note',$2,$3)", [id, notes, sess.userId]);
      if (next) {
        await c.query("update follow_ups set status = 'cancelled' where lead_id = $1 and status = 'open' and owner_id = $2 and deal_id is null", [id, sess.userId]);
        await c.query("update leads set next_followup_at = $2 where id = $1", [id, next]);
        await c.query("insert into follow_ups(lead_id, owner_id, due_at, reason, created_by) values ($1,$2,$3,$4,$2)", [id, sess.userId, next, why]);
      }
    });
  } catch (e) { return fail(e, fd); }
  revalidatePath("/leads"); revalidatePath(`/leads/${id}`);
  return { ok: "تم حفظ التعديلات" };
}

// ───────── hide / show leads (managers + admin only; enforced by the database) ─────────
export async function hideLeadAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "lead_id"), hide = s(fd, "hide") === "1", why = s(fd, "reason");
  if (!/^[0-9a-f-]{36}$/.test(id)) return { error: "عميل غير صالح" };
  try { await tx(sess.userId, (c) => c.query("select app.set_lead_hidden($1,$2,$3)", [id, hide, why || null])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/leads"); revalidatePath(`/leads/${id}`);
  flashBack(fd, hide ? "lead_hidden" : "lead_shown", "/leads");
}
export async function hideMonthAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const emp = s(fd, "emp"), month = s(fd, "month"), hide = s(fd, "hide") === "1", why = s(fd, "reason");
  if (!/^[0-9a-f-]{36}$/.test(emp) || !/^\d{4}-\d{2}$/.test(month)) return { error: "اختر موظفًا وشهرًا" };
  let n = 0;
  try { n = (await tx(sess.userId, (c) => c.query("select app.hide_leads_month($1,$2,$3,$4) n", [emp, `${month}-01`, hide, why || null]))).rows[0].n; }
  catch (e) { return fail(e, fd); }
  revalidatePath("/leads");
  return { ok: n ? `${hide ? "تم إخفاء" : "تم إظهار"} ${n} عميل` : "لا توجد عملاء لتغييرهم" };
}

export async function hidePeriodAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const scope = s(fd, "scope"), raw = s(fd, "start"), emp = s(fd, "emp"), hide = s(fd, "hide") === "1", why = s(fd, "reason");
  const start = scope === "day" ? raw.slice(0, 10) : scope === "month" ? `${raw.slice(0, 7)}-01` : `${raw.slice(0, 4)}-01-01`;
  if (!["day", "month", "year"].includes(scope) || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return { values: vals(fd), error: "اختر النطاق والتاريخ" };
  if (hide && s(fd, "confirm") !== "1") return { values: vals(fd), error: "أكّد الإخفاء أولًا" };
  let r: any;
  try { r = (await tx(sess.userId, (c) => c.query("select app.hide_period($1,$2,$3,$4,$5) r", [scope, start, /^[0-9a-f-]{36}$/.test(emp) ? emp : null, hide, why || null]))).rows[0].r; }
  catch (e) { return fail(e, fd); }
  revalidatePath("/visibility"); revalidatePath("/leads");
  return { ok: r.affected ? `${hide ? "تم إخفاء" : "تم إظهار"} ${r.affected} عميل` : hide ? "لا توجد عملاء جدد لإخفائهم في هذه الفترة (أو هي مخفية بالفعل)" : "لا يوجد ما يُظهَر لهذه الفترة" };
}

// ───── import of previous data ─────
export async function remapImportAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession(); const id = s(fd, "id");
  const mapping: Mapping = {};
  for (const f of FIELDS) { const v = s(fd, `map_${f.key}`); if (v) mapping[f.key] = v; }
  mapping.default_country = "SA";
  if (!mapping.name || !mapping.phone) return { error: "حدّد عمودي الاسم ورقم الهاتف" };
  try {
    await tx(sess.userId, async (c) => {
      const meta = (await c.query("select mapping from app.import_get($1)", [id])).rows[0];
      if (!meta) throw new Error("not found or no access");
      const headers: string[] = meta.mapping.headers ?? [];
      const raws = (await c.query("select row_no, raw from app.import_raw_rows($1)", [id])).rows as { row_no: number; raw: Record<string, string> }[];
      const table = { headers, rows: raws.map((r) => headers.map((h) => r.raw[h] ?? "")) };
      const rows = buildRows(table, mapping, mapping.default_country!).map((r, i) => ({ ...r, row_no: raws[i].row_no }));
      await c.query("select app.import_apply_mapping($1,$2::jsonb,$3::jsonb)", [id, JSON.stringify({ ...mapping, headers }), JSON.stringify(rows.map(({ raw, ...x }) => x))]);
    });
  } catch (e) { return fail(e, fd); }
  revalidatePath(`/import/${id}`);
  return { ok: "تم تطبيق ربط الأعمدة وإعادة الفحص" };
}
export async function fixImportRowAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession(); const id = s(fd, "id");
  const phone = s(fd, "phone"); const pp = phone ? parsePhoneAny(phone) : null;
  if (phone && !pp?.value) return { values: vals(fd), error: "رقم غير صالح (6 إلى 15 رقمًا)" };
  try { await tx(sess.userId, (c) => c.query("select app.import_fix_row($1,$2,$3,$4,$5)", [s(fd, "row"), s(fd, "name") || null, pp?.value ?? null, pp?.country ?? null, true])); }
  catch (e) { return fail(e, fd); }
  revalidatePath(`/import/${id}`);
  return { ok: "تم تعديل الصف وإعادة فحصه" };
}
export async function skipImportRowAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession(); const id = s(fd, "id");
  try { await tx(sess.userId, (c) => c.query("select app.import_skip_row($1,$2)", [s(fd, "row"), s(fd, "skip") !== "0"])); }
  catch (e) { return fail(e, fd); }
  revalidatePath(`/import/${id}`);
  return { ok: s(fd, "skip") === "0" ? "أُعيد الصف" : "تم تخطّي الصف" };
}
export async function cancelImportAction(fd: FormData): Promise<void> {
  const sess = await requireSession(); const id = s(fd, "id");
  await tx(sess.userId, (c) => c.query("select app.import_cancel($1)", [id]));
  redirect("/import");
}
export async function rollbackImportAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession(); const id = s(fd, "id");
  if (s(fd, "confirm") !== "1") return { error: "أكّد التراجع أولًا", values: vals(fd) };
  let r: any;
  try { r = (await tx(sess.userId, (c) => c.query("select app.import_rollback($1,$2) r", [id, s(fd, "reason")]))).rows[0].r; } catch (e) { return fail(e, fd); }
  revalidatePath(`/import/${id}`); revalidatePath("/leads");
  return { ok: `تم التراجع عن ${r.rolled_back} عميل، وأُبقي ${r.kept} لأنهم عُدّلوا بعد الاستيراد` };
}
export async function updateExistingAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession(); const id = s(fd, "id");
  try { await tx(sess.userId, (c) => c.query("select app.import_apply_update($1)", [s(fd, "row")])); } catch (e) { return fail(e, fd); }
  revalidatePath(`/import/${id}`);
  return { ok: "تم ملء الحقول الفارغة في العميل الموجود" };
}

// ───── complete deletion (Super Admin only, deliberate, logged) ─────
export async function deleteLeadAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const client = s(fd, "client_id");
  if (!/^[0-9a-f-]{36}$/.test(client)) return { error: "عميل غير صالح" };
  if (s(fd, "confirm") !== "حذف") return { error: "اكتب كلمة «حذف» للتأكيد", values: vals(fd) };
  try { await tx(sess.userId, (c) => c.query("select app.delete_client($1,$2)", [client, s(fd, "reason")])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/leads");
  flashBack(fd, "lead_deleted", "/leads");
}
export async function deleteMonthAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const emp = s(fd, "emp"), month = s(fd, "month");
  if (!/^[0-9a-f-]{36}$/.test(emp) || !/^\d{4}-\d{2}$/.test(month)) return { error: "اختر موظفًا وشهرًا" };
  if (s(fd, "confirm") !== "حذف") return { error: "اكتب كلمة «حذف» للتأكيد", values: vals(fd) };
  let n = 0;
  try { n = (await tx(sess.userId, (c) => c.query("select app.delete_leads_month($1,$2,$3) n", [emp, `${month}-01`, s(fd, "reason")]))).rows[0].n; }
  catch (e) { return fail(e, fd); }
  revalidatePath("/leads");
  flashBack(fd, "leads_deleted", "/leads");
}

export async function deleteEmployeeAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  if (s(fd, "confirm") !== "حذف") return { values: vals(fd), error: "اكتب كلمة «حذف» للتأكيد" };
  try { await tx(sess.userId, (c) => c.query("select app.delete_employee($1,$2,true)", [s(fd, "id"), s(fd, "reason")])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/employees");
  return { ok: "تم حذف الموظف نهائيًا (والعملية مسجلة في سجل التدقيق)" };
}

// ───── bulk distribution (Admin / Sales Manager) ─────
export async function remapDistributionAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession(); const id = s(fd, "id");
  const mapping: Mapping = {};
  for (const f of FIELDS) { const v = s(fd, `map_${f.key}`); if (v) mapping[f.key] = v; }
  if (!mapping.phone) return { error: "حدّد عمود رقم الهاتف" };
  try {
    await tx(sess.userId, async (c) => {
      const meta = (await c.query("select mapping from app.dist_get($1)", [id])).rows[0];
      if (!meta) throw new Error("not found or no access");
      const headers: string[] = meta.mapping.headers ?? [];
      const raws = (await c.query("select row_no, raw from app.dist_raw_rows($1)", [id])).rows as { row_no: number; raw: Record<string, string> }[];
      const table = { headers, rows: raws.map((r) => headers.map((h) => r.raw[h] ?? "")) };
      const rows = buildRows(table, mapping, "SA").map((r, i) => ({ ...r, row_no: raws[i].row_no }));
      await c.query("select app.dist_apply_mapping($1,$2::jsonb,$3::jsonb)", [id, JSON.stringify({ ...mapping, headers }), JSON.stringify(rows.map(({ raw, ...x }) => x))]);
    });
  } catch (e) { return fail(e, fd); }
  revalidatePath(`/bulk-distribution/${id}`);
  return { ok: "تم تطبيق ربط الأعمدة وإعادة الفحص" };
}
export async function skipDistributionRowAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession(); const id = s(fd, "id");
  try { await tx(sess.userId, (c) => c.query("select app.dist_skip_row($1,$2)", [s(fd, "row"), s(fd, "skip") !== "0"])); }
  catch (e) { return fail(e, fd); }
  revalidatePath(`/bulk-distribution/${id}`);
  return { ok: s(fd, "skip") === "0" ? "أُعيد الصف" : "تم استبعاد الصف من التوزيع" };
}
export async function cancelDistributionAction(fd: FormData): Promise<void> {
  const sess = await requireSession(); const id = s(fd, "id");
  await tx(sess.userId, (c) => c.query("select app.dist_cancel($1)", [id]));
  redirect("/bulk-distribution");
}

export async function distUndoPreviewAction(batch: string): Promise<{ ok: boolean; data?: any; error?: string }> {
  const sess = await requireSession();
  if (!/^[0-9a-f-]{36}$/i.test(batch)) return { ok: false, error: "طلب غير صالح" };
  try { return { ok: true, data: (await tx(sess.userId, (c) => c.query("select app.dist_undo_preview($1) d", [batch]))).rows[0].d }; }
  catch (e) { return { ok: false, error: mapError(e) }; }
}
export async function importUndoPreviewAction(batch: string): Promise<{ ok: boolean; data?: any; error?: string }> {
  const sess = await requireSession();
  if (!/^[0-9a-f-]{36}$/i.test(batch)) return { ok: false, error: "طلب غير صالح" };
  try { return { ok: true, data: (await tx(sess.userId, (c) => c.query("select app.import_undo_preview($1) d", [batch]))).rows[0].d }; }
  catch (e) { return { ok: false, error: mapError(e) }; }
}
export async function importUndoAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession(); const id = s(fd, "id");
  if (s(fd, "confirm") !== "تراجع") return { error: "اكتب كلمة «تراجع» للتأكيد" };
  try { const r = (await tx(sess.userId, (c) => c.query("select app.import_undo($1,$2) r", [id, s(fd, "reason")]))).rows[0].r; revalidatePath("/import"); revalidatePath("/leads"); return { ok: `تم التراجع عن الاستيراد: ${r.rolled_back} عميل أُلغي استيرادهم ولم يُحذف أي عميل. يمكنك الآن تصحيح الملف وإعادة رفعه.` }; }
  catch (e) { return fail(e, fd); }
}
export async function distUndoAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession(); const id = s(fd, "id");
  if (s(fd, "confirm") !== "تراجع") return { error: "اكتب كلمة «تراجع» للتأكيد" };
  try { const r = (await tx(sess.userId, (c) => c.query("select app.dist_undo($1,$2) r", [id, s(fd, "reason")]))).rows[0].r; revalidatePath("/bulk-distribution"); return { ok: `تم التراجع عن التوزيع: ${r.undone} عميل أُلغي توزيعهم ولم يُحذف أي عميل. يمكنك الآن تصحيح الملف وإعادة إرساله.` }; }
  catch (e) { return fail(e, fd); }
}

// ───── leads table: per-user colours and manual order ─────
type Ack = { ok: boolean; error?: string };
export async function setCellColorsAction(leadId: string, cols: string[], color: string | null): Promise<Ack> {
  const sess = await requireSession();
  if (!/^[0-9a-f-]{36}$/i.test(leadId) || !Array.isArray(cols) || cols.length === 0 || !cols.every((c) => (MARK_COLS as readonly string[]).includes(c)) || (color !== null && !MARK_KEYS.includes(color))) return { ok: false, error: "طلب غير صالح" };
  try { await tx(sess.userId, (c) => c.query("select app.mark_cells($1,$2::text[],$3)", [leadId, cols, color])); return { ok: true }; }
  catch (e) { return { ok: false, error: mapError(e) }; }
}
export async function reorderLeadsAction(ids: string[]): Promise<Ack> {
  const sess = await requireSession();
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 2000 || !ids.every((x) => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x))) return { ok: false, error: "طلب غير صالح" };
  try { await tx(sess.userId, (c) => c.query("select app.reorder_leads($1::uuid[])", [ids])); return { ok: true }; }
  catch (e) { return { ok: false, error: mapError(e) }; }
}
export async function resetLeadOrderAction(): Promise<Ack> {
  const sess = await requireSession();
  try { await tx(sess.userId, (c) => c.query("select app.reset_lead_order()")); return { ok: true }; }
  catch (e) { return { ok: false, error: mapError(e) }; }
}


// ───────── notes history ─────────
export type LeadNote = { id: string; body: string; created_at: string; by_name: string | null; source: string; deleted_at: string | null; deleted_by_name: string | null; delete_reason: string | null };
export async function leadNotesAction(leadId: string, fresh = false): Promise<{ notes: LeadNote[]; canDelete: boolean } | { error: string }> {
  const sess = await requireSession();
  if (!/^[0-9a-f-]{36}$/.test(leadId)) return { error: "عميل غير صالح" };
  try {
    const rows = (await tx(sess.userId, (c) => c.query(
      `select n.* from app.lead_notes($1) n where not $2::boolean
         or n.created_at >= coalesce((select l.recycled_at from leads l where l.id = $1), '-infinity'::timestamptz)`, [leadId, fresh === true]))).rows;
    return { notes: rows.map((r: any) => ({ ...r, created_at: new Date(r.created_at).toISOString(), deleted_at: r.deleted_at ? new Date(r.deleted_at).toISOString() : null })), canDelete: sess.role === "super_admin" };
  } catch { return { error: "تعذّر تحميل الملاحظات" }; }
}
export async function deleteNoteAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "note_id"), why = s(fd, "reason"), lead = s(fd, "lead_id");
  if (sess.role !== "super_admin") return { error: "حذف الملاحظات لمدير النظام فقط" };
  if (!why) return { error: "اكتب سبب الحذف", values: vals(fd) };
  if (s(fd, "confirm") !== "حذف") return { error: "اكتب كلمة «حذف» للتأكيد", values: vals(fd) };
  try { await tx(sess.userId, (c) => c.query("select app.delete_lead_note($1,$2)", [id, why]), why); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/leads"); if (/^[0-9a-f-]{36}$/.test(lead)) revalidatePath(`/leads/${lead}`);
  return { ok: "تم حذف الملاحظة (محفوظة في سجل التدقيق)" };
}

export async function dismissReleaseAction(id: string) {
  const sess = await requireSession();
  if (!/^[0-9a-f-]{36}$/.test(id)) return;
  await tx(sess.userId, (c) => c.query("update notifications set read_at = now() where id = $1 and read_at is null", [id]));
  revalidatePath("/", "layout");
}


// ───────── Phase 2: contracts ─────────
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const money = (v: unknown) => { const n = Number(String(v ?? "").replace(/[,٬\s]/g, "")); return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN; };

/** Create / edit the contract of a deal while it is still with Sales. The form sends one JSON payload (services + instalments). */
export async function saveContractAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const deal = s(fd, "deal_id");
  if (!UUID.test(deal)) return { error: "صفقة غير صالحة" };
  let p: any;
  try { p = JSON.parse(s(fd, "payload")); } catch { return { error: "بيانات العقد غير صالحة" }; }
  const items = (Array.isArray(p.items) ? p.items : []).map((i: any) => ({ service: String(i.service ?? ""), description: String(i.description ?? "").slice(0, 500) }))
    .filter((i: any) => i.service);
  const total = money(p.total);
  const installments = (Array.isArray(p.installments) ? p.installments : []).map((i: any) => ({ kind: String(i.kind ?? "installment"), due_date: String(i.due_date ?? ""), amount: money(i.amount), note: String(i.note ?? "").slice(0, 300) }))
    .filter((i: any) => i.due_date || i.amount);
  if (items.length === 0) return { error: "علّم على باقة واحدة على الأقل" };
  if (!(total > 0)) return { error: "اكتب سعر العقد (أكبر من صفر)" };
  if (installments.some((i: any) => !DATE.test(i.due_date) || !(i.amount > 0))) return { error: "كل دفعة محتاجة مبلغ وتاريخ" };
  if (installments.length && DATE.test(String(p.start_date ?? "")) && installments[0].due_date > String(p.start_date)) return { error: "تاريخ أول دفعة لازم يكون نفس تاريخ البداية أو قبله" };
  for (const k of ["start_date", "end_date", "agreed_at"]) if (p[k] && !DATE.test(String(p[k]))) return { error: "تاريخ غير صالح" };
  const discount = 0;   // no discount / VAT in contracts
  if (p.payment_method && !["tabby", "tamara", "bank_transfer"].includes(String(p.payment_method))) return { error: "اختر طريقة الدفع: تابي أو تمارا أو تحويل بنكي" };
  const payload = { package: String(p.package ?? "monthly"), duration_months: p.duration_months ? String(Math.trunc(Number(p.duration_months))) : "", start_date: p.start_date ?? "", end_date: p.end_date ?? "",
    agreed_at: p.agreed_at ?? "", discount, payment_method: String(p.payment_method ?? ""), payment_terms: String(p.payment_terms ?? "").slice(0, 2000), notes: String(p.notes ?? "").slice(0, 4000), total, items, installments };
  let id: string;
  try { id = (await tx(sess.userId, (c) => c.query("select app.contract_save($1,$2::jsonb) id", [deal, JSON.stringify(payload)]))).rows[0].id; }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath(`/deals/${deal}`); revalidatePath("/contracts"); revalidatePath("/pipeline");
  redirect(`/contracts/${id}?saved=1`);
}

const FILE_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
export async function uploadContractFileAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "contract_id"), kind = ["signed_contract", "payment_receipt"].includes(s(fd, "kind")) ? s(fd, "kind") : "other";
  const f = fd.get("file");
  if (!UUID.test(id)) return { error: "عقد غير صالح" };
  if (!(f instanceof File) || f.size === 0) return { error: "اختر الملف الأول" };
  if (f.size > 4 * 1024 * 1024) return { error: "الملف أكبر من 4 ميجا. صغّره أو صوّره بجودة أقل" };
  if (!FILE_TYPES.includes(f.type)) return { error: "نوع الملف غير مدعوم. المسموح: PDF أو صورة (JPG / PNG / WEBP)" };
  const bytes = Buffer.from(await f.arrayBuffer());   // read before opening the database transaction
  try { await tx(sess.userId, (c) => c.query("select app.contract_attach($1,$2,$3,$4,$5)", [id, kind, f.name, f.type, bytes])); }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath(`/contracts/${id}`);
  return { ok: kind === "signed_contract" ? "تم رفع العقد الموقّع" : kind === "payment_receipt" ? "تم رفع وصل الدفع" : "تم رفع الملف" };
}

export async function deleteContractFileAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "contract_id"), file = s(fd, "file_id");
  if (!UUID.test(id) || !UUID.test(file)) return { error: "ملف غير صالح" };
  try { await tx(sess.userId, (c) => c.query("select app.contract_file_delete($1)", [file]), "حذف ملف مرفوع بالغلط"); }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath(`/contracts/${id}`);
  return { ok: "تم مسح الملف" };
}

export async function submitContractAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "contract_id");
  if (!UUID.test(id)) return { error: "عقد غير صالح" };
  try { await tx(sess.userId, (c) => c.query("select app.contract_submit($1)", [id])); }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath(`/contracts/${id}`); revalidatePath("/contracts"); revalidatePath("/pipeline"); revalidatePath("/", "layout");
  return { ok: "تم إرسال العقد للمالية" };
}

export async function returnContractAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "contract_id"), why = s(fd, "reason");
  if (!UUID.test(id)) return { error: "عقد غير صالح" };
  if (!why) return { error: "اكتب سبب إرجاع العقد", values: vals(fd) };
  try { await tx(sess.userId, (c) => c.query("select app.contract_return($1,$2)", [id, why]), why); }
  catch (e) { return fail(e, fd); }
  revalidatePath(`/contracts/${id}`); revalidatePath("/contracts"); revalidatePath("/pipeline");
  return { ok: "تم إرجاع العقد للسيلز للتعديل" };
}

export async function approveContractAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "contract_id"), note = s(fd, "note");
  if (!UUID.test(id)) return { error: "عقد غير صالح" };
  try { await tx(sess.userId, (c) => c.query("select app.contract_approve($1,$2)", [id, note || null]), note || "اعتماد مالي"); }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath(`/contracts/${id}`); revalidatePath("/contracts"); revalidatePath("/pipeline"); revalidatePath("/", "layout");
  return { ok: "تم الاعتماد المالي للعقد" };
}

// ───────── Phase 3: Technical Manager hands an approved client to an Account Manager ─────────
export async function assignOpsAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "ops_id"), am = s(fd, "account_manager"), note = s(fd, "note");
  if (!UUID.test(id)) return { error: "عميل غير صالح" };
  if (!UUID.test(am)) return { error: "اختار الأكاونت مانجر", values: vals(fd) };
  try { await tx(sess.userId, (c) => c.query("select app.ops_assign($1,$2,$3)", [id, am, note || null])); }
  catch (e) { return { error: mapError(e), values: vals(fd) }; }
  revalidatePath("/operations"); revalidatePath("/");
  return { ok: "تم تحويل العميل للأكاونت مانجر" };
}

// ───────── Phase 3: tasks ─────────
export async function saveTaskAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const ops = s(fd, "ops_id"), task = s(fd, "task_id"), solo = s(fd, "solo") === "1";   // solo = individual task, no client
  if ((!solo && !UUID.test(ops)) || (task && !UUID.test(task))) return { error: "بيانات غير صالحة" };
  const p = { title: s(fd, "title").slice(0, 200), description: s(fd, "description").slice(0, 4000), assignee: s(fd, "assignee"), service: s(fd, "service"), priority: s(fd, "priority") || "normal",
    start_date: s(fd, "start_date"), due_date: s(fd, "due_date"), estimated_hours: s(fd, "estimated_hours"),
    template: UUID.test(s(fd, "template")) ? s(fd, "template") : "", needs_client: s(fd, "needs_client") === "1" };
  if (p.title.length < 2) return { error: "اكتب عنوان التاسك", values: vals(fd) };
  if (!UUID.test(p.assignee)) return { error: "اختار الموظف اللي هينفذ التاسك", values: vals(fd) };
  if (!["low", "normal", "high", "urgent"].includes(p.priority)) return { error: "أولوية غير صالحة", values: vals(fd) };
  for (const k of ["start_date", "due_date"] as const) if (p[k] && !DATE.test(p[k])) return { error: "تاريخ غير صالح", values: vals(fd) };
  if (p.estimated_hours && !(Number(p.estimated_hours) > 0 && Number(p.estimated_hours) <= 1000)) return { error: "الساعات المتوقعة رقم أكبر من صفر", values: vals(fd) };
  try { await tx(sess.userId, (c) => solo
    ? c.query("select app.task_save_solo($1,$2::jsonb)", [task || null, JSON.stringify(p)])
    : c.query("select app.task_save($1,$2,$3::jsonb)", [ops, task || null, JSON.stringify(p)])); }
  catch (e) { return { error: mapError(e), values: vals(fd) }; }
  if (!solo) revalidatePath(`/operations/${ops}`);
  revalidatePath("/tasks"); revalidatePath("/solo-tasks"); if (task) revalidatePath(`/tasks/${task}`); revalidatePath("/");
  return { ok: task ? "تم حفظ التعديل" : "تم إنشاء التاسك وإرساله للموظف" };
}
async function taskStep(fd: FormData, sql: string, okMsg: string, extra: (fd: FormData) => unknown[] | string = () => []): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "task_id");
  if (!UUID.test(id)) return { error: "تاسك غير صالح" };
  const more = extra(fd);
  if (typeof more === "string") return { error: more, values: vals(fd) };
  try { await tx(sess.userId, (c) => c.query(sql, [id, ...more])); }
  catch (e) { return { error: mapError(e), values: vals(fd) }; }
  revalidatePath(`/tasks/${id}`); revalidatePath("/tasks"); revalidatePath("/solo-tasks"); revalidatePath("/operations", "layout"); revalidatePath("/");
  return { ok: okMsg };
}
export async function startTaskAction(_: FormState, fd: FormData): Promise<FormState> { return taskStep(fd, "select app.task_start($1)", "بدأ العدّاد"); }
export async function pauseTaskAction(_: FormState, fd: FormData): Promise<FormState> { return taskStep(fd, "select app.task_pause($1)", "العدّاد وقف"); }
export async function addTaskTimeAction(_: FormState, fd: FormData): Promise<FormState> { return taskStep(fd, "select app.task_add_time($1,$2,$3)", "تم إضافة الوقت", (fd) => {
  const m = Number(s(fd, "minutes")), why = s(fd, "reason");
  if (!Number.isInteger(m) || m < 1 || m > 720) return "اكتب عدد الدقايق (من 1 لـ 720)";
  if (!why) return "اكتب سبب إضافة الوقت يدوي";
  return [m, why]; }); }
export async function submitTaskAction(_: FormState, fd: FormData): Promise<FormState> { return taskStep(fd, "select app.task_submit($1,$2,$3)", "تم تسليم التاسك للمراجعة", (fd) => {
  // any link is fine (Drive, Figma, Canva, the client's site…); "www.x.com" without https:// gets it added
  let link = s(fd, "link").replace(/\s+/g, "");
  if (link && !/^[a-z][a-z0-9+.-]*:\/\//i.test(link)) link = "https://" + link;
  if (link && !/^https?:\/\/[^\s.]+\.[^\s]+$/i.test(link) && !/^https?:\/\/localhost/i.test(link)) return "اكتب الرابط كامل، مثال: figma.com/file/... أو drive.google.com/...";
  return [link, s(fd, "note") || null]; }); }
export async function approveTaskAction(_: FormState, fd: FormData): Promise<FormState> { return taskStep(fd, "select app.task_review($1,true,$2)", "تم اعتماد التاسك", (fd) => [s(fd, "note") || null]); }
export async function rejectTaskAction(_: FormState, fd: FormData): Promise<FormState> { return taskStep(fd, "select app.task_review($1,false,$2)", "تم إرجاع التاسك للموظف للتعديل", (fd) => { const why = s(fd, "note"); return why ? [why] : "اكتب التعديل المطلوب"; }); }
export async function clientOkTaskAction(_: FormState, fd: FormData): Promise<FormState> { return taskStep(fd, "select app.task_client($1,true,$2)", "تم تسجيل موافقة العميل", (fd) => [s(fd, "note") || null]); }
export async function clientNoTaskAction(_: FormState, fd: FormData): Promise<FormState> { return taskStep(fd, "select app.task_client($1,false,$2)", "تم إرجاع التاسك للموظف بتعديل العميل", (fd) => { const why = s(fd, "note"); return why ? [why] : "اكتب التعديل اللي العميل طلبه"; }); }
export async function doneTaskAction(_: FormState, fd: FormData): Promise<FormState> { return taskStep(fd, "select app.task_mark_done($1,$2)", "التاسك اتقفل إنه تمت ✓", (fd) => [s(fd, "note") || null]); }
export async function cancelTaskAction(_: FormState, fd: FormData): Promise<FormState> { return taskStep(fd, "select app.task_cancel($1,$2)", "التاسك اتلغى", (fd) => { const why = s(fd, "note"); return why ? [why.slice(0, 500)] : "اكتب سبب الإلغاء"; }); }
export async function commentTaskAction(_: FormState, fd: FormData): Promise<FormState> { return taskStep(fd, "select app.task_comment($1,$2)", "تم إضافة التعليق", (fd) => { const b = s(fd, "body"); return b ? [b.slice(0, 2000)] : "اكتب التعليق"; }); }


export async function setOpsPackagesAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const ops = s(fd, "ops_id"), codes = fd.getAll("packages").map(String).filter((x) => /^[a-z0-9_]{2,40}$/.test(x)), st = s(fd, "start_date"), en = s(fd, "end_date");
  if (!UUID.test(ops)) return { error: "عميل غير صالح" };
  if (codes.length === 0) return { error: "علّم على باقة واحدة على الأقل", values: vals(fd) };
  if ((st && !DATE.test(st)) || (en && !DATE.test(en))) return { error: "تاريخ غير صالح", values: vals(fd) };
  try { await tx(sess.userId, (c) => c.query("select app.ops_set_packages($1,$2,$3,$4)", [ops, codes, st || null, en || null])); }
  catch (e) { return { error: mapError(e), values: vals(fd) }; }
  revalidatePath("/operations"); revalidatePath(`/operations/${ops}`);
  return { ok: "تم حفظ الباقات" };
}

// ───────── Phase 3: onboarding, templates, task files ─────────
const OB_FIELDS = ["goals", "audience", "brand_identity", "competitors", "products", "channels", "kpis", "priorities", "links", "plan"] as const;
export async function saveOnboardingAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const ops = s(fd, "ops_id");
  if (!UUID.test(ops)) return { error: "عميل غير صالح" };
  const link = s(fd, "kickoff_link");
  if (link && !/^https?:\/\/\S+$/i.test(link)) return { error: "رابط الاجتماع لازم يبدأ بـ https://", values: vals(fd) };
  const p: Record<string, string> = { kickoff_at: s(fd, "kickoff_at") ? (parseLocal(s(fd, "kickoff_at")) ?? "") : "", kickoff_link: link };
  for (const k of OB_FIELDS) p[k] = s(fd, k).slice(0, k === "plan" ? 8000 : 4000);
  try { await tx(sess.userId, (c) => c.query("select app.onboarding_save($1,$2::jsonb)", [ops, JSON.stringify(p)])); }
  catch (e) { return { error: mapError(e), values: vals(fd) }; }
  revalidatePath(`/operations/${ops}`);
  return { ok: "تم حفظ بيانات الاستلام" };
}
export async function addOnboardingItemAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const ops = s(fd, "ops_id"), seed = s(fd, "seed") === "1", label = s(fd, "label");
  if (!UUID.test(ops)) return { error: "عميل غير صالح" };
  if (!seed && label.length < 2) return { error: "اكتب البند" };
  try { await tx(sess.userId, (c) => c.query("select app.onboarding_item_add($1,$2)", [ops, seed ? null : label.slice(0, 200)])); }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath(`/operations/${ops}`);
  return { ok: seed ? "تم إضافة القايمة الجاهزة" : "تم إضافة البند" };
}
export async function setOnboardingItemAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const ops = s(fd, "ops_id"), item = s(fd, "item_id");
  if (!UUID.test(ops) || !UUID.test(item)) return { error: "بند غير صالح" };
  try { await tx(sess.userId, (c) => c.query("select app.onboarding_item_set($1,$2)", [item, s(fd, "done") === "1"])); }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath(`/operations/${ops}`);
  return {};
}
export async function saveTemplateAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const p = { title: s(fd, "title").slice(0, 200), service: s(fd, "service"), description: s(fd, "description").slice(0, 4000), estimated_hours: s(fd, "estimated_hours"),
    stage: s(fd, "stage").slice(0, 100), role: s(fd, "role"), needs_client: s(fd, "needs_client") === "1", sort: /^\d{1,3}$/.test(s(fd, "sort")) ? s(fd, "sort") : "" };
  if (p.title.length < 2) return { error: "اكتب عنوان القالب", values: vals(fd) };
  if (p.estimated_hours && !(Number(p.estimated_hours) > 0 && Number(p.estimated_hours) <= 1000)) return { error: "الساعات المتوقعة رقم أكبر من صفر", values: vals(fd) };
  try { await tx(sess.userId, (c) => c.query("select app.task_template_save($1::jsonb)", [JSON.stringify(p)])); }
  catch (e) { return { error: mapError(e), values: vals(fd) }; }
  revalidatePath("/tasks/templates");
  return { ok: "تم إضافة القالب" };
}
export async function setTemplateAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "template_id");
  if (!UUID.test(id)) return { error: "قالب غير صالح" };
  try { await tx(sess.userId, (c) => c.query("select app.task_template_set($1,$2)", [id, s(fd, "active") === "1"])); }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath("/tasks/templates");
  return {};
}
export async function uploadTaskFileAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "task_id"), f = fd.get("file");
  if (!UUID.test(id)) return { error: "تاسك غير صالح" };
  if (!(f instanceof File) || f.size === 0) return { error: "اختر الملف الأول" };
  if (f.size > 4 * 1024 * 1024) return { error: "الملف أكبر من 4 ميجا. للملفات الكبيرة حط رابط درايف في التسليم" };
  if (!FILE_TYPES.includes(f.type)) return { error: "نوع الملف غير مدعوم. المسموح: PDF أو صورة (JPG / PNG / WEBP)" };
  const bytes = Buffer.from(await f.arrayBuffer());
  try { await tx(sess.userId, (c) => c.query("select app.task_attach($1,$2,$3,$4)", [id, f.name, f.type, bytes])); }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath(`/tasks/${id}`);
  return { ok: "تم رفع الملف" };
}
export async function deleteTaskFileAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "task_id"), file = s(fd, "file_id");
  if (!UUID.test(id) || !UUID.test(file)) return { error: "ملف غير صالح" };
  try { await tx(sess.userId, (c) => c.query("select app.task_file_delete($1)", [file]), "حذف ملف مرفوع بالغلط"); }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath(`/tasks/${id}`);
  return { ok: "تم مسح الملف" };
}

// ───────── payments that actually arrived (Finance records, Finance Manager confirms) ─────────
export async function recordPaymentAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "contract_id"), amount = money(s(fd, "amount")), paid = s(fd, "paid_at"), method = s(fd, "method");
  if (!UUID.test(id)) return { error: "عقد غير صالح" };
  if (!(amount > 0)) return { error: "اكتب مبلغ الدفعة", values: vals(fd) };
  if (!DATE.test(paid)) return { error: "اختار تاريخ الدفعة", values: vals(fd) };
  if (!["tabby", "tamara", "bank_transfer"].includes(method)) return { error: "اختار طريقة الدفع", values: vals(fd) };
  const rid = s(fd, "request_id"), rec = s(fd, "receipt_id"), seq = s(fd, "installment_seq");
  const p = { amount, paid_at: paid, method, reference: s(fd, "reference").slice(0, 200), note: s(fd, "note").slice(0, 1000), receipt_id: UUID.test(rec) ? rec : "",
    installment_seq: /^\d{1,3}$/.test(seq) ? seq : "", request_id: UUID.test(rid) ? rid : "", verify: s(fd, "verify") === "1" };
  try { await tx(sess.userId, (c) => c.query("select app.payment_record($1,$2::jsonb)", [id, JSON.stringify(p)]), "تسجيل دفعة"); }
  catch (e) { return { error: mapError(e), values: vals(fd) }; }
  revalidatePath(`/contracts/${id}`); revalidatePath("/");
  return { ok: p.verify ? "تم تسجيل الدفعة وتأكيدها" : "تم تسجيل الدفعة — مستنية تأكيد المدير المالي" };
}
export async function decidePaymentAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "contract_id"), pay = s(fd, "payment_id"), ok = s(fd, "ok") === "1", why = s(fd, "reason");
  if (!UUID.test(id) || !UUID.test(pay)) return { error: "دفعة غير صالحة" };
  if (!ok && !why) return { error: "اكتب سبب الرفض", values: vals(fd) };
  try { await tx(sess.userId, (c) => c.query("select app.payment_decide($1,$2,$3)", [pay, ok, why || null]), why || "تأكيد دفعة"); }
  catch (e) { return { error: mapError(e), values: vals(fd) }; }
  revalidatePath(`/contracts/${id}`); revalidatePath("/");
  return { ok: ok ? "الدفعة اتأكدت" : "الدفعة اترفضت" };
}

// ───────── admin messages to employees ─────────
export async function sendBroadcastAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  if (!["super_admin", "operations_manager", "account_manager"].includes(sess.role)) return { error: "مش مسموح لك تبعت رسائل" };
  const title = s(fd, "title"), body = s(fd, "body"), audience = s(fd, "audience") || "all", req = s(fd, "request_id"), allowReply = fd.get("allow_reply") === "1";
  const picked = fd.getAll("employees").map(String).filter((x) => UUID.test(x));
  if (!title) return { error: "اكتب عنوان الرسالة", values: vals(fd) };
  if (!body) return { error: "اكتب نص الرسالة", values: vals(fd) };
  if (title.length > 120 || body.length > 2000) return { error: "الرسالة طويلة: العنوان لحد 120 حرف والنص لحد 2000", values: vals(fd) };
  if (audience === "selected" && picked.length === 0) return { error: "اختر موظف واحد على الأقل", values: vals(fd) };
  let n: number;
  try { n = (await tx(sess.userId, (c) => c.query("select app.broadcast_send($1,$2,$3,$4::uuid[],$5,$6) n", [title, body, audience, picked, UUID.test(req) ? req : null, allowReply]))).rows[0].n; }
  catch (e) { return fail(e, fd); }
  revalidatePath("/messages");
  return { ok: `تم إرسال الرسالة إلى ${n} موظف. هتظهرلهم في نفس اللحظة${allowReply ? "، وردودهم هتوصلك هنا" : ""}.` };
}

/** «تراجع عن الرسالة»: the sender (or the admin) withdraws a message from every employee's screen. */
export async function recallBroadcastAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "id");
  if (!UUID.test(id)) return { error: "رسالة غير صالحة" };
  const users = fd.getAll("users").map(String).filter((u) => UUID.test(u));
  if (!users.length) return { error: "اختار الموظفين اللي عاوز تسحب منهم الرسالة" };
  let n = 0;
  try { n = (await tx(sess.userId, (c) => c.query("select app.broadcast_recall($1, $2::uuid[]) n", [id, users]))).rows[0].n; }
  catch (e) { return fail(e, fd); }
  revalidatePath("/messages");
  return { ok: `اتسحبت الرسالة من ${n} موظف` };
}

/** An employee answers a message that asks for replies (from the pop-up or the notifications page). */
export async function replyBroadcastAction(broadcastId: string, text: string): Promise<{ ok?: boolean; error?: string }> {
  const sess = await requireSession();
  const body = String(text ?? "").trim().slice(0, 2000);
  if (!UUID.test(broadcastId)) return { error: "رسالة غير صالحة" };
  if (!body) return { error: "اكتب ردك الأول" };
  try { await tx(sess.userId, (c) => c.query("select app.broadcast_reply($1,$2)", [broadcastId, body])); }
  catch (e) { const m = String((e as Error).message); return { error: /replies closed/.test(m) ? "الرسالة دي مش بتستقبل ردود" : "ماقدرناش نبعت الرد، جرّب تاني" }; }
  revalidatePath("/notifications"); revalidatePath("/", "layout");
  return { ok: true };
}
export async function replyBroadcastFormAction(_: FormState, fd: FormData): Promise<FormState> {
  const r = await replyBroadcastAction(s(fd, "broadcast_id"), s(fd, "body"));
  return r.error ? { error: r.error, values: vals(fd) } : { ok: "اتبعت ردك ✓" };
}

export async function saveDailyReportAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const body = s(fd, "body"), links = s(fd, "links");
  if (!body) return { values: vals(fd), error: "اكتب اللي عملته النهارده" };
  try { await tx(sess.userId, (c) => c.query("select app.daily_report_save($1,$2)", [body, links || null])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/reports");
  return { ok: "تم حفظ تقرير النهارده" };
}

/** Edit the client's details from the technical side (admins, Technical Manager, the client's Account Manager). */
export async function opsClientUpdateAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const ops = s(fd, "ops_id");
  if (!/^[0-9a-f-]{36}$/.test(ops)) return { error: "عميل غير صالح" };
  if (!s(fd, "name")) return { values: vals(fd), error: "اكتب اسم العميل" };
  if (!s(fd, "phone")) return { values: vals(fd), error: "رقم الجوال مطلوب" };
  const cp = buildContactPayload(fd);
  if (cp.error) return { values: vals(fd), error: cp.error };
  const sd = s(fd, "start_date"), ed = s(fd, "end_date");
  if ((sd && !DATE.test(sd)) || (ed && !DATE.test(ed))) return { values: vals(fd), error: "تاريخ غير صالح" };
  if (sd && ed && ed < sd) return { values: vals(fd), error: "تاريخ النهاية قبل تاريخ البداية" };
  const payload = { name: s(fd, "name").slice(0, 200), business_name: s(fd, "business_name").slice(0, 200), contact_person: s(fd, "contact_person").slice(0, 200), city: s(fd, "city").slice(0, 100), ...cp.payload,
    ...(fd.has("start_date") ? { start_date: sd, end_date: ed } : {}) };
  try {
    const r = (await tx(sess.userId, (c) => c.query("select app.ops_client_update($1,$2::jsonb) r", [ops, JSON.stringify(payload)]))).rows[0].r;
    if (r.status === "duplicate")
      return { values: vals(fd), error: `${r.kind === "store" ? "رابط المتجر" : "الرقم"} ده متسجل على عميل تاني${r.existing_name ? ` «${r.existing_name}»` : ""}${r.owner_name ? ` عند ${r.owner_name}` : ""}. ماتحفظش حاجة.` };
  } catch (e) { return fail(e, fd); }
  revalidatePath("/operations"); revalidatePath(`/operations/${ops}`); revalidatePath("/"); revalidatePath("/clients", "layout");
  return { ok: "تم حفظ بيانات العميل" };
}

/** Upload the client's signed contract (Account Manager of the client, Technical Manager, admin). */
export async function uploadOpsContractAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const ops = s(fd, "ops_id"), f = fd.get("file");
  if (!UUID.test(ops)) return { error: "عميل غير صالح" };
  if (!(f instanceof File) || f.size === 0) return { error: "اختار ملف العقد الأول" };
  if (f.size > 4 * 1024 * 1024) return { error: "الملف أكبر من 4 ميجا" };
  if (!FILE_TYPES.includes(f.type)) return { error: "نوع الملف غير مدعوم. المسموح: PDF أو صورة (JPG / PNG / WEBP)" };
  try { await tx(sess.userId, async (c) => c.query("select app.ops_contract_attach($1,$2,$3,$4)", [ops, f.name, f.type, Buffer.from(await f.arrayBuffer())])); }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath("/operations", "layout"); revalidatePath("/clients", "layout");
  return { ok: "اترفع العقد ✓" };
}
export async function deleteOpsContractAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "file_id");
  if (!UUID.test(id)) return { error: "ملف غير صالح" };
  try { await tx(sess.userId, (c) => c.query("select app.ops_contract_delete($1)", [id])); }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath("/operations", "layout"); revalidatePath("/clients", "layout");
  return { ok: "اتمسح الملف" };
}

export async function renewContractAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const ops = s(fd, "ops_id"); const start = s(fd, "start_date"), end = s(fd, "end_date");
  if (!UUID.test(ops)) return { values: vals(fd), error: "عميل غير صالح" };
  if (!start) return { values: vals(fd), error: "حدّد تاريخ بداية التعاقد" };
  if (end && end < start) return { values: vals(fd), error: "تاريخ النهاية لازم يكون بعد البداية" };
  const packages = fd.getAll("packages").map(String).filter(Boolean);
  try { await tx(sess.userId, (c) => c.query("select app.ops_period_add($1,$2,$3,$4,$5)", [ops, start, end || null, s(fd, "note") || null, packages.length ? packages : null])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/operations", "layout"); revalidatePath("/clients", "layout");
  return { ok: "تم تسجيل مدة التعاقد" };
}

export async function editPeriodAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "period_id"); const start = s(fd, "start_date"), end = s(fd, "end_date");
  if (!UUID.test(id)) return { values: vals(fd), error: "مدة غير صالحة" };
  if (!start) return { values: vals(fd), error: "حدّد تاريخ بداية التعاقد" };
  if (end && end < start) return { values: vals(fd), error: "تاريخ النهاية لازم يكون بعد البداية" };
  const packages = fd.getAll("packages").map(String).filter(Boolean);
  try { await tx(sess.userId, (c) => c.query("select app.ops_period_update($1,$2,$3,$4,$5)", [id, start, end || null, s(fd, "note") || null, packages.length ? packages : null])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/operations", "layout"); revalidatePath("/clients", "layout");
  return { ok: "تم تعديل المدة" };
}

export async function deletePeriodAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const id = s(fd, "period_id");
  if (!UUID.test(id)) return { error: "مدة غير صالحة" };
  try { await tx(sess.userId, (c) => c.query("select app.ops_period_delete($1)", [id])); }
  catch (e) { return { error: mapError(e) }; }
  revalidatePath("/operations", "layout"); revalidatePath("/clients", "layout");
  return { ok: "اتمسحت المدة" };
}

/** Super admin: change an employee's role (and his direct manager) — permissions apply on his next page load. */
export async function setEmployeeRoleAction(_: FormState, fd: FormData): Promise<FormState> {
  const sess = await requireSession();
  const role = s(fd, "role"), reason = s(fd, "reason");
  if (!role) return { values: vals(fd), error: "اختار الدور الجديد" };
  if (!reason) return { values: vals(fd), error: "اكتب سبب التغيير" };
  try { await tx(sess.userId, (c) => c.query("select app.set_employee_role($1,$2,$3,$4)", [s(fd, "id"), role, s(fd, "manager") || null, reason])); }
  catch (e) { return fail(e, fd); }
  revalidatePath("/employees");
  return { ok: "تم تغيير الدور. هيبان عند الموظف من أول صفحة يفتحها." };
}
