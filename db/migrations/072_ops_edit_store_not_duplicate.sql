-- 072: «تعديل بيانات العميل» (Account Manager / Technical Manager / admin) accepts a store link that is already on another
-- client. The phone is the only duplicate criterion (standing rule); only another client's phone still refuses the save.
begin;
do $$ declare d text; d0 text; begin
  select replace(pg_get_functiondef('app.ops_client_update(uuid,jsonb)'::regprocedure), E'\r\n', E'\n') into d; d0 := d;
  d := replace(d, $x$   where ci.client_id <> v limit 1;$x$, $x$   where ci.client_id <> v and ci.kind = 'phone' limit 1;$x$);
  if d = d0 then raise exception 'base changed: ops_client_update'; end if;
  execute d;
end $$;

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
commit;
