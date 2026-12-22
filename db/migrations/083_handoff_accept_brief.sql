-- 083: on accept, the sales records a reason + a brief about the client (reject already has a reason/note).
-- Plus a breakdown of a tele's handoffs in a period: who each lead went to, who accepted, who rejected, with reasons/brief.

alter table lead_handoffs add column if not exists accept_reason text;
alter table lead_handoffs add column if not exists brief text;

-- accept now takes an optional reason + brief; params default null so the older 1-arg call still resolves here across a deploy
drop function if exists app.accept_handoff(uuid);
create or replace function app.accept_handoff(p_lead uuid, p_reason text default null, p_brief text default null)
returns void language plpgsql security definer set search_path to 'public','app' as $function$
declare h lead_handoffs; v_name text;
begin
  if app.me() is null then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into h from lead_handoffs where lead_id = p_lead and status = 'pending_review' for update;
  if not found then
    if exists (select 1 from lead_handoffs where lead_id = p_lead and status in ('accepted','rejected')) then raise exception 'handoff already decided'; end if;
    raise exception 'no pending handoff for this lead';
  end if;
  if h.to_employee_id is distinct from app.me() then raise exception 'not allowed' using errcode = '42501'; end if;
  update lead_handoffs set status = 'accepted', decided_by = app.me(), decided_at = now(),
         accept_reason = nullif(btrim(p_reason), ''), brief = nullif(btrim(p_brief), '') where id = h.id;
  update leads set lead_status = 'Accepted by Sales', updated_by = app.me() where id = p_lead;
  perform app._ensure_deal(p_lead, app.me(), 'Qualified');
  insert into lead_activities(lead_id, kind, status_to, note, created_by)
    values (p_lead, 'assignment', 'Accepted by Sales', 'قبل السيلز العميل' ||
            coalesce(' — ' || nullif(btrim(p_brief), ''), ''), app.me());
  select c.name into v_name from clients c join leads l on l.client_id = c.id where l.id = p_lead;
  perform app._notify(h.from_employee_id, 'handoff_accepted', 'تم قبول العميل الذي حوّلته', v_name || ' — قبله ' || app.emp_name(app.me()), '/leads?tab=handed', 'hoacc:' || h.id);
end $function$;

-- a tele's handoffs in a date range: client, which sales, status, and the reason/brief behind each decision
create or replace function app.handoff_breakdown(p_emp uuid, p_start date, p_end date)
returns table(lead_id uuid, client_name text, business_name text, to_name text, status text,
              reject_reason text, reject_note text, accept_reason text, brief text, handed_at timestamptz, decided_at timestamptz)
language sql stable security definer set search_path to 'public','app' as $function$
  select h.lead_id, c.name, c.business_name, app.emp_name(h.to_employee_id), h.status,
         h.reject_reason, h.reject_note, h.accept_reason, h.brief, h.handed_at, h.decided_at
    from lead_handoffs h join leads l on l.id = h.lead_id join clients c on c.id = l.client_id
   where h.from_employee_id = p_emp
     and (app.me() = p_emp or app.is_admin() or app.is_report(p_emp))
     and h.handed_at >= (p_start::timestamp at time zone app.company_tz())
     and h.handed_at <  ((p_end + 1)::timestamp at time zone app.company_tz())
   order by h.handed_at desc
$function$;

revoke execute on all functions in schema app from public;
grant execute on all functions in schema app to ghamer_app;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'app' and p.proname like '\_%' loop
    execute format('revoke execute on function %s from ghamer_app', f.sig);
  end loop;
end $$;
grant execute on function app._tech_ops_role(text) to ghamer_app;
