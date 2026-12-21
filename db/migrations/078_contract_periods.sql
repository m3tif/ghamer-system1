-- 078: contract renewal history. Each renewal adds a period (start → end); older periods are kept as a log.
-- The newest period is the current one, mirrored onto client_operations.start_date/end_date.

create table if not exists ops_contract_periods (
  id uuid primary key default gen_random_uuid(),
  ops_id uuid not null references client_operations(id) on delete cascade,
  start_date date not null,
  end_date date,
  note text,
  created_by uuid references employees(id),
  created_at timestamptz not null default now()
);
create index if not exists ops_contract_periods_ops_idx on ops_contract_periods(ops_id, start_date desc);
alter table ops_contract_periods enable row level security;  -- reached only through the SECURITY DEFINER functions below

-- backfill: one period per ops that already has a start date, so history isn't empty
insert into ops_contract_periods (ops_id, start_date, end_date, created_at)
select o.id, o.start_date, o.end_date, coalesce(o.updated_at, now())
  from client_operations o
 where o.start_date is not null
   and not exists (select 1 from ops_contract_periods p where p.ops_id = o.id);

-- add a renewal period (same edit gate as editing the client) and make it the current one
create or replace function app.ops_period_add(p_ops uuid, p_start date, p_end date, p_note text)
returns jsonb language plpgsql security definer set search_path to 'public','app' as $function$
declare v uuid := app._ops_client(p_ops);
begin
  if v is null then raise exception 'no access' using errcode = '42501'; end if;
  if p_start is null then raise exception 'start date required'; end if;
  if p_end is not null and p_end < p_start then raise exception 'end date is before start date'; end if;
  insert into ops_contract_periods(ops_id, start_date, end_date, note, created_by)
    values (p_ops, p_start, p_end, nullif(btrim(p_note), ''), app.me());
  update client_operations set start_date = p_start, end_date = p_end, updated_at = now() where id = p_ops;
  return jsonb_build_object('status', 'ok');
end $function$;

-- list the periods for anyone who can see this client's operations
create or replace function app.ops_periods(p_ops uuid)
returns table(id uuid, start_date date, end_date date, note text, by_name text, created_at timestamptz)
language sql stable security definer set search_path to 'public','app' as $function$
  select p.id, p.start_date, p.end_date, p.note, app.emp_name(p.created_by), p.created_at
    from ops_contract_periods p
    join client_operations o on o.id = p.ops_id
   where p.ops_id = p_ops and app._ops_visible(o.account_manager_id)
   order by p.start_date desc, p.created_at desc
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
