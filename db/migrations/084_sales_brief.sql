-- 084: the tele writes a "client brief for sales" (after a call). It lives on the lead, shows to the sales,
-- and appears in the handoff breakdown.

alter table leads add column if not exists sales_brief text;

drop function if exists app.handoff_breakdown(uuid, date, date);
create or replace function app.handoff_breakdown(p_emp uuid, p_start date, p_end date)
returns table(lead_id uuid, client_name text, business_name text, to_name text, status text,
              reject_reason text, reject_note text, accept_reason text, brief text, sales_brief text, handed_at timestamptz, decided_at timestamptz)
language sql stable security definer set search_path to 'public','app' as $function$
  select h.lead_id, c.name, c.business_name, app.emp_name(h.to_employee_id), h.status,
         h.reject_reason, h.reject_note, h.accept_reason, h.brief, l.sales_brief, h.handed_at, h.decided_at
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
