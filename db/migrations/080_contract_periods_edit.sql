-- 080: edit and delete contract periods (not just add). After any change the "current" dates on
-- client_operations are re-synced to the newest remaining period.

create or replace function app._ops_period_resync(p_ops uuid) returns void
language plpgsql security definer set search_path to 'public','app' as $function$
declare r record;
begin
  select start_date, end_date into r from ops_contract_periods where ops_id = p_ops order by start_date desc, created_at desc limit 1;
  update client_operations set start_date = r.start_date, end_date = r.end_date, updated_at = now() where id = p_ops;
end $function$;

-- add: insert then re-sync current to the newest period
create or replace function app.ops_period_add(p_ops uuid, p_start date, p_end date, p_note text)
returns jsonb language plpgsql security definer set search_path to 'public','app' as $function$
declare v uuid := app._ops_client(p_ops);
begin
  if v is null then raise exception 'no access' using errcode = '42501'; end if;
  if p_start is null then raise exception 'start date required'; end if;
  if p_end is not null and p_end < p_start then raise exception 'end date is before start date'; end if;
  insert into ops_contract_periods(ops_id, start_date, end_date, note, created_by)
    values (p_ops, p_start, p_end, nullif(btrim(p_note), ''), app.me());
  perform app._ops_period_resync(p_ops);
  return jsonb_build_object('status', 'ok');
end $function$;

create or replace function app.ops_period_update(p_id uuid, p_start date, p_end date, p_note text)
returns jsonb language plpgsql security definer set search_path to 'public','app' as $function$
declare v_ops uuid;
begin
  select ops_id into v_ops from ops_contract_periods where id = p_id;
  if v_ops is null or app._ops_client(v_ops) is null then raise exception 'no access' using errcode = '42501'; end if;
  if p_start is null then raise exception 'start date required'; end if;
  if p_end is not null and p_end < p_start then raise exception 'end date is before start date'; end if;
  update ops_contract_periods set start_date = p_start, end_date = p_end, note = nullif(btrim(p_note), '') where id = p_id;
  perform app._ops_period_resync(v_ops);
  return jsonb_build_object('status', 'ok');
end $function$;

create or replace function app.ops_period_delete(p_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public','app' as $function$
declare v_ops uuid;
begin
  select ops_id into v_ops from ops_contract_periods where id = p_id;
  if v_ops is null or app._ops_client(v_ops) is null then raise exception 'no access' using errcode = '42501'; end if;
  delete from ops_contract_periods where id = p_id;
  perform app._ops_period_resync(v_ops);
  return jsonb_build_object('status', 'ok');
end $function$;

revoke execute on all functions in schema app from public;
grant execute on all functions in schema app to ghamer_app;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'app' and p.proname like '\_%' loop
    execute format('revoke execute on function %s from ghamer_app', f.sig);
  end loop;
end $$;
grant execute on function app._tech_ops_role(text) to ghamer_app;
