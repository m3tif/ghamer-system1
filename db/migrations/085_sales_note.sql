-- 085: the sales writes their own brief about the client (editable anytime, not only at accept).
-- Shows in the handoff breakdown's reason/brief column.

alter table leads add column if not exists sales_note text;

-- only the assigned sales (or an admin) can write it
create or replace function app.set_sales_note(p_lead uuid, p_note text) returns void
language plpgsql security definer set search_path to 'public','app' as $function$
begin
  if app.me() is null then raise exception 'not allowed' using errcode = '42501'; end if;
  if not (app.is_admin() or exists (select 1 from leads where id = p_lead and assigned_sales_id = app.me())) then
    raise exception 'not allowed' using errcode = '42501'; end if;
  update leads set sales_note = nullif(btrim(p_note), ''), updated_by = app.me() where id = p_lead;
end $function$;

drop function if exists app.handoff_breakdown(uuid, date, date);
create or replace function app.handoff_breakdown(p_emp uuid, p_start date, p_end date)
returns table(lead_id uuid, client_name text, business_name text, to_name text, status text,
              reject_reason text, reject_note text, accept_reason text, brief text, sales_brief text, sales_note text, handed_at timestamptz, decided_at timestamptz)
language sql stable security definer set search_path to 'public','app' as $function$
  select h.lead_id, c.name, c.business_name, app.emp_name(h.to_employee_id), h.status,
         h.reject_reason, h.reject_note, h.accept_reason, h.brief, l.sales_brief, l.sales_note, h.handed_at, h.decided_at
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
