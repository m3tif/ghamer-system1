-- 090: «الداتا الجديدة»
--  * while a lead is in a tele's «الداتا الجديدة» she can hand it to sales whatever the old result was (Not Interested / Invalid Contact included)
--  * a batch gives each lead to someone other than the tele who added it (who keeps seeing and editing it) or who holds it now
do $patch$
declare d text; d0 text;
begin
  d0 := replace(pg_get_functiondef('app.handoff_lead(uuid,uuid,text,text)'::regprocedure), E'\r\n', E'\n');
  if position('recycle_batch' in d0) = 0 then
    d := replace(d0, $o$  if v_status in ('Not Interested','Invalid Contact','Pending Sales Review'$o$,
      $n$  if v_status in ('Not Interested','Invalid Contact')
     and not exists (select 1 from leads where id = p_lead and recycle_batch is not null and current_owner_id = app.me()) then
    raise exception 'lead status does not allow handoff';
  end if;
  if v_status in ('Pending Sales Review'$n$);
    if d = d0 then raise exception 'handoff_lead anchor not found'; end if;
    execute d;
  end if;

  d0 := replace(pg_get_functiondef('app.recycle_distribute(int,uuid[],text)'::regprocedure), E'\r\n', E'\n');
  if position('original_creator_id' in d0) = 0 then
    d := replace(d0, 'select l.id, l.current_owner_id' || E'\n', 'select l.id, l.current_owner_id, l.original_creator_id' || E'\n');
    if d = d0 then raise exception 'recycle select anchor'; end if; d0 := d;
    d := replace(d0, E'     limit p_count\n', '');
    if d = d0 then raise exception 'recycle limit anchor'; end if; d0 := d;
    d := replace(d0, '    v_to := v_emps[(i % n) + 1];',
$n$    exit when i >= p_count;
    -- the one with the fewest so far, never the tele who added the lead or who holds it now
    v_to := null;
    select x.id into v_to from unnest(v_emps) with ordinality x(id, ord)
     where x.id is distinct from rec.original_creator_id and x.id is distinct from rec.current_owner_id
     order by coalesce((v_counts ->> x.id::text)::int, 0), x.ord limit 1;
    continue when v_to is null;$n$);
    if d = d0 then raise exception 'recycle pick anchor'; end if;
    execute d;
  end if;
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
