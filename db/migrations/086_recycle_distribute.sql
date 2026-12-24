-- 086: recycle old leads — reassign the oldest not-yet-recycled, non-active leads to chosen tele sales,
-- tag them with a batch name, and show them in a new "الباشا بيمسي" tab. Re-runnable: each run takes the next slice.

alter table leads add column if not exists recycled_at timestamptz;
alter table leads add column if not exists recycle_batch text;
create index if not exists leads_recycled_idx on leads(recycle_batch) where recycle_batch is not null;

-- distribute the oldest p_count eligible leads round-robin across p_emps, tagging them p_batch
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
    select l.id, l.current_owner_id
      from leads l
     where l.recycled_at is null
       and l.archived_at is null
       and l.lead_status not in ('Interested','Qualified Lead','Pending Sales Review','Accepted by Sales','Meeting Scheduled','Meeting Completed')
       and not exists (select 1 from client_operations o where o.client_id = l.client_id)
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

-- add a 'recycle' scope to list_leads (the 13-arg overload the app uses): show leads tagged with a recycle batch
do $patch$
declare d text; d0 text;
begin
  d0 := replace(pg_get_functiondef('app.list_leads(text,text,text,date,uuid,uuid,text,text,text,integer,integer,text,text)'::regprocedure), E'\r\n', E'\n');
  if position($$$16 = 'recycle'$$ in d0) > 0 then return; end if;  -- already patched
  d := replace(d0,
    $old$        and (coalesce($16,'') = '' or ($16 = 'added' and l.original_creator_id = $10)$old$,
    $new$        and (coalesce($16,'') = '' or ($16 = 'recycle' and l.recycle_batch is not null) or ($16 = 'added' and l.original_creator_id = $10)$new$);
  if d = d0 then raise exception 'list_leads scope anchor not found'; end if;
  execute d;
end $patch$;

revoke execute on all functions in schema app from public;
grant execute on all functions in schema app to ghamer_app;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'app' and p.proname like '\_%' loop
    execute format('revoke execute on function %s from ghamer_app', f.sig);
  end loop;
end $$;
grant execute on function app._tech_ops_role(text) to ghamer_app;
