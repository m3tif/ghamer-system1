import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupDb, teardown, run, ids, admin, leadPayload, sendAccepted, contractPayload, signContract, register } from "./helpers";

const dealOf = async (lead: string) => (await admin.query("select id from deals where lead_id=$1", [lead])).rows[0].id as string;
const list = async (who: string, status: string | null = null) => (await run(who, "select * from app.ops_list($1)", [status])).rows;

describe("Phase 3 — approved clients go to the Technical Manager, who hands them to an Account Manager", () => {
  let contract: string; let op: string;
  beforeAll(async () => {
    await setupDb("ghamer_test_ops");
    const deal = await dealOf(await sendAccepted("tele1", "sales1", leadPayload({ name: "متجر الورد", phone: "0572000001", status: "Interested" })));
    contract = await signContract("sales1", deal, { ...contractPayload({ start: "2027-01-01" }), total: 9000, items: [{ service: "seo" }, { service: "media" }] });
  });
  afterAll(teardown);

  it("nothing reaches operations before financial approval", async () => {
    expect((await list("techmgr")).length).toBe(0);
    expect((await admin.query("select count(*)::int n from client_operations")).rows[0].n).toBe(0);
  });
  it("on approval the client lands in the Technical Manager queue once, and she is notified", async () => {
    await run("fin", "select app.contract_approve($1,null)", [contract]);
    await run("fin", "select app.contract_approve($1,null)", [contract]);
    const rows = await list("techmgr", "new");
    expect(rows.length).toBe(1);
    op = rows[0].id;
    expect(rows[0].client_name).toBe("متجر الورد");
    expect(rows[0].packages).toEqual(["باقة سيو", "باقة ميديا"]);
    expect(rows[0].sales_name).toBe("خالد");
    expect((await admin.query("select count(*)::int n from notifications where kind='ops_new' and user_id=$1", [ids.techmgr])).rows[0].n).toBe(1);
  });
  it("who sees the queue: Technical Manager and admins; an Account Manager only his own; nobody else; no direct table access", async () => {
    for (const w of ["techmgr", "super", "gm"]) expect((await list(w)).length).toBe(1);
    for (const w of ["am1", "am2", "sales1", "tele1", "fin", "designer"]) expect((await list(w)).length).toBe(0);
    await expect(run("techmgr", "select * from client_operations")).rejects.toThrow(/permission denied/);
    await expect(run("techmgr", "update client_operations set status='assigned'")).rejects.toThrow(/permission denied/);
  });
  it("the Technical Manager sees technical things only: no contracts, no employee list", async () => {
    expect((await run("techmgr", "select count(*)::int n from contracts")).rows[0].n).toBe(0);
    expect((await run("techmgr", "select app.has_perm('employees.view') e, app.has_perm('contracts.view') c")).rows[0]).toEqual({ e: false, c: false });
  });
  it("she hands the client to an Account Manager; he sees it and is told; only an active Account Manager can be picked", async () => {
    const ams = (await run("techmgr", "select * from app.ops_account_managers()")).rows;
    expect(ams.map((a: any) => a.full_name).sort()).toEqual(["أكاونت 1", "أكاونت 2"]);
    await expect(run("am1", "select app.ops_assign($1,$2,null)", [op, ids.am1])).rejects.toThrow(/not allowed/);
    await expect(run("sales1", "select app.ops_assign($1,$2,null)", [op, ids.am1])).rejects.toThrow(/not allowed/);
    await expect(run("techmgr", "select app.ops_assign($1,$2,null)", [op, ids.designer])).rejects.toThrow(/invalid account manager/);
    await run("techmgr", "select app.ops_assign($1,$2,'ابدأ بالسيو')", [op, ids.am1]);
    await run("techmgr", "select app.ops_assign($1,$2,'ابدأ بالسيو')", [op, ids.am1]);           // twice = once
    const mine = await list("am1");
    expect(mine.length).toBe(1); expect(mine[0].status).toBe("assigned"); expect(mine[0].assign_note).toBe("ابدأ بالسيو");
    expect((await list("am2")).length).toBe(0);
    expect((await list("techmgr", "new")).length).toBe(0);
    expect((await admin.query("select count(*)::int n from notifications where kind='ops_assigned' and user_id=$1", [ids.am1])).rows[0].n).toBe(1);
  });
  it("moving the client to another Account Manager tells both, and it is all in the audit log", async () => {
    await run("techmgr", "select app.ops_assign($1,$2,null)", [op, ids.am2]);
    expect((await list("am1")).length).toBe(0); expect((await list("am2")).length).toBe(1);
    expect((await admin.query("select count(*)::int n from notifications where kind='ops_unassigned' and user_id=$1", [ids.am1])).rows[0].n).toBe(1);
    const a = (await admin.query("select action, reason from audit_logs where entity_type='client_operations' and entity_id=$1 order by at", [op])).rows;
    expect(a.map((x: any) => x.action)).toEqual(["INSERT", "UPDATE", "UPDATE"]);
    expect(a[1].reason).toBe("ابدأ بالسيو"); expect(a[2].reason).toBe("تغيير الأكاونت مانجر");
  });
  it("the new technical job titles exist as roles", async () => {
    const r = (await admin.query("select code, name_ar from roles where code in ('seo_specialist','ui_designer','developer','designer','content_creator','media_buyer') order by code")).rows;
    expect(r.length).toBe(6);
    expect((await admin.query("select name_ar from roles where code='operations_manager'")).rows[0].name_ar).toBe("المدير التقني");
  });
  it("an existing client goes straight to the Technical Manager; she sets the packages, then hands it to an Account Manager", async () => {
    await expect(register("sales1", { ...leadPayload({ name: "قائم", phone: "0572000099" }), mode: "existing" })).rejects.toThrow(/not allowed/);
    const r = await register("super", { ...leadPayload({ name: "عميل قديم", phone: "0572000099" }), mode: "existing", call_notes: "شغالين معاه من 2024" });
    expect(r.status).toBe("created"); expect(r.lead_id).toBeNull();
    const q = (await run("techmgr", "select * from app.ops_list('new')")).rows.find((x: any) => x.client_name === "عميل قديم");
    expect(q.is_existing).toBe(true); expect(q.packages).toEqual([]); expect(q.contract_no).toBeNull(); expect(q.contract_notes).toBe("شغالين معاه من 2024");
    expect((await admin.query("select count(*)::int n from notifications where kind='ops_new' and user_id=$1 and title='عميل قائم جديد'", [ids.techmgr])).rows[0].n).toBe(1);
    await expect(run("techmgr", "select app.ops_assign($1,$2,null)", [q.id, ids.am1])).rejects.toThrow(/packages required/);
    await expect(run("am1", "select app.ops_set_packages($1,$2,null,null)", [q.id, ["seo"]])).rejects.toThrow(/not allowed/);
    await expect(run("techmgr", "select app.ops_set_packages($1,$2,null,null)", [q.id, []])).rejects.toThrow(/packages required/);
    await expect(run("techmgr", "select app.ops_set_packages($1,$2,null,null)", [q.id, ["paid_ads"]])).rejects.toThrow(/invalid service/);
    await run("techmgr", "select app.ops_set_packages($1,$2,'2026-01-01','2026-12-31')", [q.id, ["full_service", "seo"]]);
    await run("techmgr", "select app.ops_set_packages($1,$2,'2026-01-01','2026-12-31')", [q.id, ["full_service"]]);
    await run("techmgr", "select app.ops_assign($1,$2,null)", [q.id, ids.am2]);
    const mine = (await run("am2", "select * from app.ops_list(null)")).rows.find((x: any) => x.id === q.id);
    expect(mine.packages).toEqual(["باقة خدمة كاملة"]); expect(String(mine.start_date).length).toBeGreaterThan(0);
    expect((await run("am2", "select * from app.ops_steps($1)", [q.id])).rows.length).toBe(10);
    // a client with a contract cannot get packages this way
    const op = (await run("techmgr", "select id from app.ops_list(null) where not is_existing")).rows[0].id;
    await expect(run("techmgr", "select app.ops_set_packages($1,$2,null,null)", [op, ["seo"]])).rejects.toThrow(/come from the contract/);
    // the same phone cannot be added twice to the technical queue
    expect((await register("super", { ...leadPayload({ name: "تكرار", phone: "0572000099" }), mode: "existing" })).status).toBe("ops_exists");
  });
  it("the Technical Manager can add an existing client herself (the Account Manager too, since 071); Sales cannot", async () => {
    await expect(register("sales1", { ...leadPayload({ name: "x", phone: "0572000088" }), mode: "existing" })).rejects.toThrow(/not allowed/);
    const r = await register("techmgr", { ...leadPayload({ name: "قائم من التقني", phone: "0572000088" }), mode: "existing", packages: ["seo"] });
    expect(r.status).toBe("created");
    const q = (await run("techmgr", "select * from app.ops_list('new')")).rows.find((x: any) => x.client_name === "قائم من التقني");
    expect(q.is_existing).toBe(true); expect(q.packages).toEqual(["باقة سيو"]);
    await run("techmgr", "select app.ops_assign($1,$2,null)", [q.id, ids.am1]);
  });
  it("an existing client already in the CRM goes to the technical queue on the SAME record; the lead, its owner and notes stay as they are; the owner is told", async () => {
    const r0 = await register("tele1", leadPayload({ name: "", phone: "0572000777" }));
    const before = (await admin.query("select l.id, l.current_owner_id, l.lead_status, c.name, c.status from leads l join clients c on c.id=l.client_id where l.id=$1", [r0.lead_id])).rows[0];
    const r = await register("techmgr", { ...leadPayload({ name: "عميل قديم بجد", phone: "0572000777" }), mode: "existing", packages: ["seo"], call_notes: "شغالين معاه من سنة" });
    expect(r.status).toBe("created"); expect(r.matched).toBe(true); expect(r.client_id).toBe(r0.client_id); expect(r.owner_name).toBeTruthy();
    const after = (await admin.query("select l.id, l.current_owner_id, l.lead_status, c.name, c.status from leads l join clients c on c.id=l.client_id where l.id=$1", [r0.lead_id])).rows[0];
    expect({ ...after, name: before.name }).toEqual(before); expect(after.name).toBe("عميل قديم بجد");   // only the blank name got filled
    expect((await admin.query("select count(*)::int n from clients c join client_identifiers ci on ci.client_id=c.id where ci.value like '%572000777'")).rows[0].n).toBe(1);
    const q = (await run("techmgr", "select * from app.ops_list('new')")).rows.find((x: any) => x.id === r.ops_id);
    expect(q.is_existing).toBe(true); expect(q.packages).toEqual(["باقة سيو"]);
    expect((await admin.query("select count(*)::int n from notifications where user_id=$1 and title='عميلك طلع عميل قائم عندنا'", [ids.tele1])).rows[0].n).toBe(1);
    expect((await register("techmgr", { ...leadPayload({ name: "x", phone: "0572000777" }), mode: "existing" })).status).toBe("ops_exists");
    // a normal (tele) registration of the same phone is still a duplicate as before
    expect((await register("tele2", leadPayload({ name: "x", phone: "0572000777" }))).status).toBe("duplicate");
  });
  it("the client's details can be edited by the admin, the Technical Manager and the client's own Account Manager only", async () => {
    const r = await register("techmgr", { ...leadPayload({ name: "قبل التعديل", phone: "0572000555" }), mode: "existing", packages: ["seo"] });
    const op = r.ops_id;
    const pl = (name: string, phones: string[], store?: string) => JSON.stringify({ name, business_name: "متجر جديد", contact_person: "أبو أحمد", city: "الرياض",
      identifiers: [...phones.map((v, i) => ({ kind: "phone", value: v, label: i ? "alt_mobile" : "mobile" })), ...(store ? [{ kind: "store", value: store, label: "store" }] : [])],
      contacts: phones.map((v, i) => ({ label: i ? "alt_mobile" : "mobile", phone: v, is_primary: !i, phone_raw: v, phone_country: "SA" })),
      stores: store ? [{ url_raw: "https://" + store, url_key: store }] : [] });
    const upd = (who: string, body: string) => run(who, "select app.ops_client_update($1,$2::jsonb) r", [op, body]).then((x) => x.rows[0].r);
    expect((await upd("techmgr", pl("بعد التعديل", ["+966572000556", "+966572000557"], "newstore.sa"))).status).toBe("updated");
    const g = (await run("techmgr", "select app.ops_client_get($1) r", [op])).rows[0].r;
    expect(g.name).toBe("بعد التعديل"); expect(g.business_name).toBe("متجر جديد"); expect(g.phone).toBe("+966572000556"); expect(g.alt_phone).toBe("+966572000557"); expect(g.stores).toEqual(["https://newstore.sa"]);
    // the old phone is free again; a phone of ANOTHER client is refused and nothing is saved
    const d = await upd("super", pl("محاولة", ["+966572000001"]));
    expect(d.status).toBe("duplicate"); expect(d.existing_name).toBe("متجر الورد");
    expect((await run("super", "select app.ops_client_get($1) r", [op])).rows[0].r.name).toBe("بعد التعديل");
    await expect(upd("techmgr", JSON.stringify({ name: "x", identifiers: [] }))).rejects.toThrow(/phone required/);
    // a store link that another client already has is accepted (only the phone counts as a duplicate)
    const other = (await admin.query("select client_id from client_identifiers where kind='phone' and value='+966572000001'")).rows[0].client_id;
    await admin.query("insert into client_identifiers(client_id, kind, value) values ($1,'store','shared-store.sa')", [other]);
    expect((await upd("techmgr", pl("بعد التعديل", ["+966572000556", "+966572000557"], "shared-store.sa"))).status).toBe("updated");
    expect((await run("techmgr", "select app.ops_client_get($1) r", [op])).rows[0].r.stores).toEqual(["https://shared-store.sa"]);
    // account manager: only once the client is his
    await expect(upd("am1", pl("am", ["+966572000556"]))).rejects.toThrow(/no access/);
    await run("techmgr", "select app.ops_assign($1,$2,null)", [op, ids.am1]);
    expect((await upd("am1", pl("عدّلها الأكاونت", ["+966572000556"]))).status).toBe("updated");
    await expect(upd("am2", pl("x", ["+966572000556"]))).rejects.toThrow(/no access/);
    for (const who of ["sales1", "tele1", "designer", "fin"]) await expect(upd(who, pl("x", ["+966572000556"]))).rejects.toThrow(/no access/);
    expect((await admin.query("select count(*)::int n from audit_logs where entity_type='clients' and entity_id=$1 and action='UPDATE'", [r.client_id])).rows[0].n).toBeGreaterThanOrEqual(2);
  });
  it("the Account Manager can add an existing client too; it goes to the Technical Manager's queue like hers", async () => {
    for (const w of ["tele1", "sales1", "designer"]) await expect(register(w, { ...leadPayload({ name: "قائم ممنوع", phone: "0572000188" }), mode: "existing" })).rejects.toThrow(/not allowed/);
    const r = await register("am1", { ...leadPayload({ name: "قائم من الأكاونت", phone: "0572000188" }), mode: "existing" });
    expect(r.status).toBe("created");
    const q = (await run("techmgr", "select * from app.ops_list('new')")).rows.find((x: any) => x.client_name === "قائم من الأكاونت");
    expect(q).toBeTruthy(); expect(q.is_existing).toBe(true);
    expect((await admin.query("select count(*)::int n from notifications where user_id = $1 and body like '%قائم من الأكاونت%'", [ids.techmgr])).rows[0].n).toBeGreaterThan(0);
  });
});
