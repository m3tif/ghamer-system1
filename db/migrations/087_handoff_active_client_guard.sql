-- 087: block handing a lead to sales when its phone belongs to a real working client
-- (a client that already has operations). Phone is matched on its normalized digits,
-- same rule the leads search uses: strip non-digits, then drop leading zeros.

-- returns the subset of p_leads whose phone matches a client that has operations
create or replace function app.leads_active_client(p_leads uuid[])
returns table(id uuid)
language sql security definer set search_path to 'public','app' as $function$
  with ops_phones as (
    select distinct nullif(ltrim(regexp_replace(cc.phone, '\D', '', 'g'), '0'), '') as ph
      from client_operations o
      join client_contacts cc on cc.client_id = o.client_id
  )
  select l.id
    from leads l
   where l.id = any(p_leads)
     and exists (
       select 1
         from client_contacts mc
         join ops_phones p on p.ph = nullif(ltrim(regexp_replace(mc.phone, '\D', '', 'g'), '0'), '')
        where mc.client_id = l.client_id
     );
$function$;

-- enforce the same rule server-side on the handoff itself
create or replace function app.handoff_lead(p_lead uuid, p_to uuid, p_note text, p_status text default null)
 returns jsonb language plpgsql security definer set search_path to 'public','app'
as $function$
declare v_status text; v_ho uuid; v_admin uuid; v_name text;
begin
  if not app.has_perm('leads.handoff') then raise exception 'not allowed' using errcode = '42501'; end if;
  if not app.lead_visible(p_lead) then raise exception 'no access' using errcode = '42501'; end if;
  if exists (select 1 from app.leads_active_client(array[p_lead])) then
    raise exception 'الرقم ده عميل فعلي شغال معانا — ممنوع يتبعت للسيلز';
  end if;
  select l.lead_status, c.name into v_status, v_name from leads l join clients c on c.id = l.client_id where l.id = p_lead for update of l;
  if v_status in ('Not Interested','Invalid Contact','Pending Sales Review','Accepted by Sales','Meeting Scheduled','Meeting Completed') then
    raise exception 'lead status does not allow handoff';
  end if;
  if exists (select 1 from lead_handoffs where lead_id = p_lead and status in ('pending_distribution','pending_review')) then
    raise exception 'lead already handed off';
  end if;
  if v_status not in ('Interested','Qualified Lead','Rejected by Sales') then
    if p_status is null or p_status not in ('Interested','Qualified Lead') then
      raise exception 'lead must be Interested or Qualified before handoff';
    end if;
    update leads set lead_status = p_status, last_contact_at = now(), updated_by = app.me() where id = p_lead;
    insert into lead_activities(lead_id, kind, status_from, status_to, note, created_by)
      values (p_lead, 'status_change', v_status, p_status, 'تحديث الحالة عند الإرسال إلى السيلز', app.me());
  end if;
  if p_to is not null and not exists (select 1 from users u join roles r on r.id = u.role_id
                                       where u.id = p_to and u.is_active and r.code in ('sales_rep','sales_manager')) then
    raise exception 'invalid sales representative';
  end if;
  insert into lead_handoffs(lead_id, from_employee_id, to_employee_id, status, note, assigned_at, assigned_by)
  values (p_lead, app.me(), p_to, case when p_to is null then 'pending_distribution' else 'pending_review' end, nullif(btrim(p_note),''),
          case when p_to is null then null else now() end, case when p_to is null then null else app.me() end)
  returning id into v_ho;
  if p_to is null then
    update leads set handed_off_at = coalesce(handed_off_at, now()), lead_status = 'Pending Sales Review', updated_by = app.me() where id = p_lead;
    insert into lead_activities(lead_id, kind, status_to, note, created_by) values (p_lead, 'assignment', 'Pending Sales Review', 'تم إرسال العميل للإدارة لتوزيعه على السيلز', app.me());
    for v_admin in select u.id from users u join roles r on r.id = u.role_id where r.code = 'super_admin' and u.is_active loop
      perform app._notify(v_admin, 'lead_pending_distribution', 'عميل بانتظار التوزيع على السيلز', v_name, '/distribution', 'dist:' || v_ho || ':' || v_admin);
    end loop;
  else
    perform app._assign_to_sales(p_lead, p_to, nullif(btrim(p_note),''));
  end if;
  return jsonb_build_object('handoff_id', v_ho, 'status', case when p_to is null then 'pending_distribution' else 'pending_review' end);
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
