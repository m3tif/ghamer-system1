-- 076: targets become a custom date range (starts_on → ends_on) that the admin sets, instead of a fixed month.
-- Achievement is counted within that range. Existing monthly targets are kept (backfilled to that month's range).

alter table targets add column if not exists starts_on date;
alter table targets add column if not exists ends_on date;

update targets set starts_on = period_month where starts_on is null;
update targets set ends_on = (period_month + interval '1 month' - interval '1 day')::date where ends_on is null;

alter table targets alter column starts_on set not null;
alter table targets alter column ends_on set not null;
alter table targets alter column period_month drop not null;

-- one target per employee+metric per start date (lets the same month hold different ranges)
alter table targets drop constraint if exists targets_employee_id_period_month_metric_key;
alter table targets drop constraint if exists targets_emp_metric_start_key;
alter table targets add constraint targets_emp_metric_start_key unique (employee_id, metric, starts_on);
alter table targets drop constraint if exists targets_range_ck;
alter table targets add constraint targets_range_ck check (ends_on >= starts_on);

-- keep the three date columns consistent however a row is inserted (month-only or range-only both work)
create or replace function app._targets_fill_range() returns trigger language plpgsql as $function$
begin
  if new.starts_on is null then new.starts_on := coalesce(new.period_month, date_trunc('month', current_date)::date); end if;
  if new.ends_on is null then new.ends_on := (new.starts_on + interval '1 month' - interval '1 day')::date; end if;
  if new.period_month is null then new.period_month := date_trunc('month', new.starts_on)::date; end if;
  return new;
end $function$;
drop trigger if exists targets_fill_range on targets;
create trigger targets_fill_range before insert or update on targets for each row execute function app._targets_fill_range();

-- the active target for an employee: the range that contains today (latest start wins), with achievement counted inside it
drop function if exists app.perf_target(uuid, date);
drop function if exists app.perf_target(uuid);
create or replace function app.perf_target(p_emp uuid)
returns table(metric text, done integer, goal numeric, starts_on date, ends_on date)
language plpgsql stable security definer set search_path to 'public','app' as $function$
declare v_role text; v_metric text; s timestamptz; e timestamptz;
begin
  if not (app.me() = p_emp or app.is_admin() or app.is_report(p_emp)) then raise exception 'no access' using errcode = '42501'; end if;
  select r.code into v_role from users u join roles r on r.id = u.role_id where u.id = p_emp;
  v_metric := case when v_role = 'sales_rep' then 'deals_won' else 'handed_off' end;
  metric := v_metric;
  select t.target_value, t.starts_on, t.ends_on into goal, perf_target.starts_on, perf_target.ends_on
    from targets t
    where t.employee_id = p_emp and t.metric = v_metric and current_date between t.starts_on and t.ends_on
    order by t.starts_on desc limit 1;
  if perf_target.starts_on is null then done := 0; return next; return; end if;
  s := (perf_target.starts_on::timestamp at time zone app.company_tz());
  e := ((perf_target.ends_on + 1)::timestamp at time zone app.company_tz());  -- end day inclusive
  if v_role = 'sales_rep' then
    done := (select count(distinct d.id)::int from deals d
               join deal_stage_history h on h.deal_id = d.id and h.to_stage = 'Signed / Finance Pending'
             where d.owner_sales_id = p_emp and h.at >= s and h.at < e);
  else
    done := (select count(distinct hh.lead_id)::int from lead_handoffs hh
             where hh.from_employee_id = p_emp and hh.handed_at >= s and hh.handed_at < e);
  end if;
  return next;
end $function$;

-- compatibility wrapper so code still calling perf_target(emp, month) keeps working across a deploy (month ignored)
create or replace function app.perf_target(p_emp uuid, p_month date)
returns table(metric text, done integer, goal numeric, starts_on date, ends_on date)
language sql stable security definer set search_path to 'public','app' as $function$
  select * from app.perf_target(p_emp);
$function$;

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
