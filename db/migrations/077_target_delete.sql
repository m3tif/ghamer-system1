-- 077: let admins delete a target (so a target can be removed/replaced). Mirrors the update policy.
drop policy if exists tg_delete on targets;
create policy tg_delete on targets for delete
  using (app.has_perm('targets.edit') and (app.is_super() or app.is_report(employee_id)));

grant delete on targets to ghamer_app;
grant update on targets to ghamer_app;  -- was missing: re-saving an existing target (upsert → update) was denied
