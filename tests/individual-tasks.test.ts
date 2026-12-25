import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupDb, teardown, run, ids, admin } from "./helpers";

const save = async (who: string, task: string | null, p: any) => (await run(who, "select app.task_save_solo($1,$2::jsonb) id", [task, JSON.stringify(p)])).rows[0].id as string;
const get = async (who: string, id: string) => (await run(who, "select app.task_get($1) j", [id])).rows[0]?.j;
const list = async (who: string) => (await run(who, "select * from app.task_list('all',null)")).rows.map((r: any) => r.id);

describe("individual tasks (no client)", () => {
  let task: string;
  beforeAll(async () => { await setupDb("ghamer_test_solo"); });
  afterAll(teardown);

  it("technical manager, account manager and super admin create them; nobody else", async () => {
    for (const w of ["designer", "sales1", "tele1", "fin", "gm"]) await expect(save(w, null, { title: "مهمة", assignee: ids.designer })).rejects.toThrow(/not allowed/);
    await expect(save("am1", null, { title: "مهمة", assignee: ids.sales1 })).rejects.toThrow(/invalid assignee/);
    await expect(save("am1", null, { title: "مهمة", assignee: ids.am2 })).rejects.toThrow(/invalid assignee/);
    task = await save("am1", null, { title: "بروفايل الشركة", assignee: ids.designer, due_date: "2027-01-05" });
    await save("techmgr", null, { title: "تقرير", assignee: ids.am1 }); await save("super", null, { title: "تجهيز", assignee: ids.seo });
    expect((await admin.query("select count(*)::int n from notifications where kind='task_new' and user_id=$1", [ids.designer])).rows[0].n).toBe(1);
  });
  it("seen by its creator, the assignee, the technical manager and admins only", async () => {
    for (const w of ["am1", "designer", "techmgr", "super", "gm"]) { expect((await get(w, task))?.client_name).toBe("تاسك فردي"); expect(await list(w)).toContain(task); }
    for (const w of ["am2", "seo", "sales1", "tele1"]) { expect((await get(w, task)) ?? null).toBeNull(); expect(await list(w)).not.toContain(task); }
  });
  it("full cycle: timer, comment, file, hand in, changes, approve — reviewed by the creator", async () => {
    await run("designer", "select app.task_start($1)", [task]);
    expect((await run("designer", "select * from app.daily_report_my_tasks()")).rows[0].client_name).toBe("تاسك فردي");
    await run("designer", "select app.task_comment($1,'سؤال')", [task]);
    expect((await admin.query("select count(*)::int n from notifications where kind='task_comment' and user_id=$1", [ids.am1])).rows[0].n).toBe(1);
    const file = (await run("designer", "select app.task_attach($1,'a.pdf','application/pdf',$2) id", [task, Buffer.from("%PDF-1.4 x")])).rows[0].id;
    expect((await run("am1", "select * from app.attachment_get($1)", [file])).rows.length).toBe(1);
    expect((await run("am2", "select * from app.attachment_get($1)", [file])).rows.length).toBe(0);
    await run("designer", "select app.task_submit($1,null,null)", [task]);
    await expect(run("am2", "select app.task_review($1,true,null)", [task])).rejects.toThrow(/not allowed/);
    await run("am1", "select app.task_review($1,false,'عدّل')", [task]);
    await expect(save("am2", task, { title: "سرقة", assignee: ids.seo })).rejects.toThrow(/no access/);
    await save("am1", task, { title: "بروفايل الشركة 2", assignee: ids.designer });
    await run("designer", "select app.task_submit($1,null,null)", [task]);
    await run("am1", "select app.task_review($1,true,null)", [task]);
    expect((await get("am1", task)).status).toBe("approved");
  });
  it("a task for yourself: start it, then close it with «done»", async () => {
    const own = await save("am1", null, { title: "ليا", assignee: ids.am1 });
    await run("am1", "select app.task_start($1)", [own]);
    expect((await get("am1", own)).can_mark_done).toBe(true);
    await run("am1", "select app.task_mark_done($1,null)", [own]);
    expect((await get("am1", own)).status).toBe("approved");
    expect((await get("am2", own)) ?? null).toBeNull();
  });
});
