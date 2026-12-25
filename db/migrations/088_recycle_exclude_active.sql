-- 088: recycle only distributes leads that can actually be handed to sales.
-- Exclude leads whose phone belongs to a real working client (has operations),
-- in addition to the existing exclusion of leads whose own client has operations.

create or replace function app.recycle_distribute(p_count int, p_emps uuid[], p_batch text)
returns jsonb language plpgsql security definer set search_path to 'public','app' as $function$
declare v_emps uuid[]; n int; v_batch text := nullif(btrim(p_batch), ''); rec record; i int := 0; v_counts jsonb := '{}'::jsonb; v_to uuid;
begin
  if not app.is_super() then raise exception 'not allowed' using errcode = '42501'; end if;
  if v_batch is null then raise exception 'batch name required'; end if;
  if coalesce(p_count, 0) <= 0 then raise exception 'count must be positive'; end if;
  select array_agg(u.id order by x.ord) into v_emps
    from unnest(p_emps) with ordinality x(id, ord)
    join users u on u.id = x.id join roles r on r.id = u.role_id
    where u.is_active and r.code = 'tele_sales';
  n := coalesce(array_length(v_emps, 1), 0);
  if n = 0 then raise exception 'no valid tele sales'; end if;
  for rec in
    with ops_phones as (
      select distinct nullif(ltrim(regexp_replace(cc.phone, '\D', '', 'g'), '0'), '') as ph
        from client_operations o join client_contacts cc on cc.client_id = o.client_id
    )
    select l.id, l.current_owner_id
      from leads l
     where l.recycled_at is null and l.archived_at is null
       and l.lead_status not in ('Interested','Qualified Lead','Pending Sales Review','Accepted by Sales','Meeting Scheduled','Meeting Completed')
       and not exists (select 1 from client_operations o where o.client_id = l.client_id)
       and not exists (
         select 1 from client_contacts mc
         join ops_phones p on p.ph = nullif(ltrim(regexp_replace(mc.phone, '\D', '', 'g'), '0'), '')
          where mc.client_id = l.client_id)
     order by l.created_at asc, l.seq asc
     limit p_count
  loop
    v_to := v_emps[(i % n) + 1];
    update leads set current_owner_id = v_to, assigned_sales_id = null, handed_off_at = null,
           hidden_at = null, hidden_by = null, hidden_reason = null,
           recycled_at = now(), recycle_batch = v_batch, updated_by = app.me()
     where id = rec.id;
    if v_to is distinct from rec.current_owner_id then
      insert into lead_assignments(lead_id, kind, from_employee_id, to_employee_id, assigned_by, reason)
        values (rec.id, 'owner', rec.current_owner_id, v_to, app.me(), 'ري سايكل — ' || v_batch);
    end if;
    v_counts := jsonb_set(v_counts, array[v_to::text], to_jsonb(coalesce((v_counts ->> v_to::text)::int, 0) + 1));
    i := i + 1;
  end loop;
  return jsonb_build_object('distributed', i, 'per_employee', v_counts);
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
