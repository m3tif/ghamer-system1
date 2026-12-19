-- 075: role-aware monthly performance target for the home screen and the targets page.
--  - tele_sales: "clients handed to sales this month" (metric key 'handed_off')
--  - sales_rep : "deals signed this month"           (metric key 'deals_won', same measure as sales_stats)
-- Reads the goal from the existing targets table. Read-only; changes no data.

-- allow the new 'handed_off' metric alongside the existing ones
alter table targets drop constraint if exists targets_metric_check;
alter table targets add constraint targets_metric_check
  check (metric = any (array['new_leads','handed_off','completed_meetings','deals_won','contracted_revenue']));

create or replace function app.perf_target(p_emp uuid, p_month date)
returns table(metric text, done integer, goal numeric)
language plpgsql stable security definer set search_path to 'public','app' as $function$
declare
  s timestamptz := (p_month::timestamp at time zone app.company_tz());
  e timestamptz := ((p_month + interval '1 month')::timestamp at time zone app.company_tz());
  v_role text;
begin
  if not (app.me() = p_emp or app.is_admin() or app.is_report(p_emp)) then raise exception 'no access' using errcode = '42501'; end if;
  select r.code into v_role from users u join roles r on r.id = u.role_id where u.id = p_emp;
  if v_role = 'sales_rep' then
    metric := 'deals_won';
    done := (select count(distinct d.id)::int from deals d
               join deal_stage_history h on h.deal_id = d.id and h.to_stage = 'Signed / Finance Pending'
             where d.owner_sales_id = p_emp and h.at >= s and h.at < e);
  else
    metric := 'handed_off';
    done := (select count(distinct hh.lead_id)::int from lead_handoffs hh
             where hh.from_employee_id = p_emp and hh.handed_at >= s and hh.handed_at < e);
  end if;
  goal := (select t.target_value from targets t
           where t.employee_id = p_emp and t.period_month = p_month and t.metric = perf_target.metric);
  return next;
end $function$;

revoke execute on all functions in schema app from public;
grant execute on all functions in schema app to ghamer_app;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'app' and p.proname like '\_%' loop
    execute format('revoke execute on function %s from ghamer_app', f.sig);
  end loop;
end $$;
revoke execute on function app.audit_row() from ghamer_app;
revoke execute on function app.audit_block_changes() from ghamer_app;
revoke execute on function app.protect_clients() from ghamer_app;
revoke execute on function app.protect_leads() from ghamer_app;
revoke execute on function app.protect_meetings() from ghamer_app;
revoke execute on function app.touch_updated_at() from ghamer_app;
revoke execute on function app.set_created_month() from ghamer_app;
revoke execute on function app._notes_guard() from ghamer_app;
revoke execute on function app._notes_first() from ghamer_app;
grant execute on function app._tech_ops_role(text) to ghamer_app;
