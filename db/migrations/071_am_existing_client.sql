-- 071: the Account Manager can add an existing client («إضافة عميل قائم») like the Technical Manager. Same flow: the
-- client goes to the Technical Manager's queue, who sets the packages and assigns the Account Manager.
begin;
do $$ declare d text; d0 text; begin
  select replace(pg_get_functiondef('app.register_lead(jsonb)'::regprocedure), E'\r\n', E'\n') into d; d0 := d;
  -- the existing-client check is the only one of its kind in register_lead
  if (length(d) - length(replace(d, $x$if not (app.is_super() or app.role_code() = 'operations_manager') then raise exception 'not allowed'$x$, ''))) <> length($x$if not (app.is_super() or app.role_code() = 'operations_manager') then raise exception 'not allowed'$x$) then
    raise exception 'base changed: register_lead (check not found once)'; end if;
  d := replace(d, $x$if not (app.is_super() or app.role_code() = 'operations_manager') then raise exception 'not allowed'$x$,
                  $x$if not (app.is_super() or app.role_code() in ('operations_manager','account_manager')) then raise exception 'not allowed'$x$);
  if d = d0 then raise exception 'base changed: register_lead'; end if;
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
