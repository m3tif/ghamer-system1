-- 074: admin can put a single account into "blackout" — the user stays able to sign in, but every app page shows a
-- full-screen loading screen instead of the real pages, until an admin turns it off. Nothing is moved or deleted:
-- the account stays active, its password is unchanged, and all its clients, notes and history stay as they are.
-- Turning blackout on/off is recorded in the audit log (via the users audit trigger) under the admin who did it.
-- No notification is sent to anyone. Only the super admin with employees.manage can set it. Safe to run more than once.

alter table users add column if not exists blackout boolean not null default false;

create or replace function app.set_blackout(p_user uuid, p_on boolean, p_reason text)
returns void language plpgsql security definer set search_path to 'public','app' as $function$
begin
  if not (app.is_super() and app.has_perm('employees.manage')) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_user = app.me() then raise exception 'cannot change own status'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'reason required'; end if;
  perform set_config('app.reason', p_reason, true);
  update users set blackout = p_on where id = p_user;   -- audited by the users trigger; nothing else is touched
end $function$;

drop function if exists app.session_get(text);
create or replace function app.session_get(p_hash text)
 returns table(user_id uuid, full_name text, email citext, role_code text, role_name_ar text, mfa_verified boolean, mfa_required boolean, mfa_enabled boolean, must_change_password boolean, unread integer, pending_review integer, perms text[], blackout boolean)
 language plpgsql security definer set search_path to 'public' as $function$
begin
  update sessions set last_seen_at = now() where token_hash = p_hash and last_seen_at < now() - interval '1 minute';
  return query
    select u.id, e.full_name, u.email, r.code, r.name_ar, s.mfa_verified, r.mfa_required, u.mfa_enabled, u.must_change_password,
           (select count(*)::int from notifications n where n.user_id = u.id and n.read_at is null),
           (select count(*)::int from lead_handoffs h where h.to_employee_id = u.id and h.status = 'pending_review'),
           coalesce((select array_agg(rp.permission_key) from role_permissions rp where rp.role_id = r.id), '{}'),
           u.blackout
    from sessions s join users u on u.id = s.user_id join employees e on e.id = u.id join roles r on r.id = u.role_id
    where s.token_hash = p_hash and s.expires_at > now() and u.is_active;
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
