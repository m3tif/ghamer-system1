-- 089: «الداتا الجديدة»
--  * the tab holds only the recycled leads given to THIS tele (or that she handed over after getting them), not every recycled lead she can see
--  * those leads no longer repeat under «الداتا المستلمة» / «الداتا المنقولة»
--  * future batches skip leads whose status can't be handed to sales (Not Interested / Invalid Contact)
do $patch$
declare d text; d0 text; mine text := '(l.current_owner_id = $10 or (l.handed_by_id = $10 and l.handed_off_at is not null))';
begin
  d0 := replace(pg_get_functiondef('app.list_leads(text,text,text,date,uuid,uuid,text,text,text,integer,integer,text,text)'::regprocedure), E'\r\n', E'\n');
  if position('l.recycle_batch is not null and ' || mine in d0) = 0 then
    d := replace(d0, $o$($16 = 'recycle' and l.recycle_batch is not null)$o$, $n$($16 = 'recycle' and l.recycle_batch is not null and $n$ || mine || ')');
    if d = d0 then raise exception 'list_leads recycle anchor not found'; end if;
    d0 := d;
    d := replace(d0, $o$($16 in ('received','transferred') and l.original_creator_id <> $10$o$,
                     $n$($16 in ('received','transferred') and not (l.recycle_batch is not null and $n$ || mine || $n$) and l.original_creator_id <> $10$n$);
    if d = d0 then raise exception 'list_leads transferred anchor not found'; end if;
    execute d;
  end if;

  d0 := replace(pg_get_functiondef('app.recycle_distribute(int,uuid[],text)'::regprocedure), E'\r\n', E'\n');
  if position('Invalid Contact' in d0) = 0 then
    d := replace(d0, $o$l.lead_status not in ('Interested',$o$, $n$l.lead_status not in ('Not Interested','Invalid Contact','Interested',$n$);
    if d = d0 then raise exception 'recycle_distribute anchor not found'; end if;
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
