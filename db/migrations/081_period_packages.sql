-- 081: record the package(s) on each contract period, so a renewal can carry a changed package.
-- For an existing client, saving the newest period's packages also updates the live packages (ops_services).
-- Package params default to null, so code still calling the 4-arg add/update keeps working across a deploy.

alter table ops_contract_periods add column if not exists packages text[];

-- backfill the newest period per ops with the client's current packages
update ops_contract_periods p set packages = (
    select nullif(array_agg(os.service_code order by os.sort), '{}') from ops_services os where os.ops_id = p.ops_id)
 where p.packages is null
   and p.id = (select p2.id from ops_contract_periods p2 where p2.ops_id = p.ops_id order by p2.start_date desc, p2.created_at desc limit 1);

-- set the live packages for an existing client (no-op for contract clients, whose packages come from the contract)
create or replace function app._ops_sync_packages(p_ops uuid, p_codes text[]) returns void
language plpgsql security definer set search_path to 'public','app' as $function$
declare o client_operations;
begin
  if coalesce(array_length(p_codes, 1), 0) = 0 then return; end if;
  select * into o from client_operations where id = p_ops for update;
  if not found or not o.is_existing then return; end if;
  if exists (select 1 from unnest(p_codes) x where not exists (select 1 from services s where s.code = x and s.is_active)) then
    raise exception 'invalid service'; end if;
  perform set_config('app.reason', 'تحديث باقات العميل مع التجديد', true);
  delete from ops_services where ops_id = o.id and service_code <> all(p_codes);
  insert into ops_services(ops_id, service_code, sort)
    select o.id, x.code, x.n from unnest(p_codes) with ordinality x(code, n)
    on conflict (ops_id, service_code) do update set sort = excluded.sort;
end $function$;

drop function if exists app.ops_period_add(uuid, date, date, text);
create or replace function app.ops_period_add(p_ops uuid, p_start date, p_end date, p_note text, p_packages text[] default null)
returns jsonb language plpgsql security definer set search_path to 'public','app' as $function$
declare v uuid := app._ops_client(p_ops);
begin
  if v is null then raise exception 'no access' using errcode = '42501'; end if;
  if p_start is null then raise exception 'start date required'; end if;
  if p_end is not null and p_end < p_start then raise exception 'end date is before start date'; end if;
  insert into ops_contract_periods(ops_id, start_date, end_date, note, packages, created_by)
    values (p_ops, p_start, p_end, nullif(btrim(p_note), ''), nullif(p_packages, '{}'), app.me());
  perform app._ops_period_resync(p_ops);
  perform app._ops_sync_packages(p_ops, p_packages);  -- new period is the newest → update live packages
  return jsonb_build_object('status', 'ok');
end $function$;

drop function if exists app.ops_period_update(uuid, date, date, text);
create or replace function app.ops_period_update(p_id uuid, p_start date, p_end date, p_note text, p_packages text[] default null)
returns jsonb language plpgsql security definer set search_path to 'public','app' as $function$
declare v_ops uuid; v_is_newest boolean;
begin
  select ops_id into v_ops from ops_contract_periods where id = p_id;
  if v_ops is null or app._ops_client(v_ops) is null then raise exception 'no access' using errcode = '42501'; end if;
  if p_start is null then raise exception 'start date required'; end if;
  if p_end is not null and p_end < p_start then raise exception 'end date is before start date'; end if;
  update ops_contract_periods set start_date = p_start, end_date = p_end, note = nullif(btrim(p_note), ''),
         packages = coalesce(nullif(p_packages, '{}'), packages) where id = p_id;
  perform app._ops_period_resync(v_ops);
  v_is_newest := p_id = (select id from ops_contract_periods where ops_id = v_ops order by start_date desc, created_at desc limit 1);
  if v_is_newest then perform app._ops_sync_packages(v_ops, p_packages); end if;  -- only the current period drives live packages
  return jsonb_build_object('status', 'ok');
end $function$;

drop function if exists app.ops_periods(uuid);
create or replace function app.ops_periods(p_ops uuid)
returns table(id uuid, start_date date, end_date date, note text, packages text[], by_name text, created_at timestamptz)
language sql stable security definer set search_path to 'public','app' as $function$
  select p.id, p.start_date, p.end_date, p.note, p.packages, app.emp_name(p.created_by), p.created_at
    from ops_contract_periods p join client_operations o on o.id = p.ops_id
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
grant execute on function app._tech_ops_role(text) to ghamer_app;
