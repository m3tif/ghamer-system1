-- 091: individual tasks — not tied to a client (tasks.ops_id is null).
-- Created by the technical manager, an account manager or the super admin. Whoever created it runs it (edit, review, close),
-- exactly like the account manager does for a client's task; the technical manager and admins see all of them.
alter table tasks alter column ops_id drop not null;
alter table tasks drop constraint if exists tasks_individual_check;
alter table tasks add constraint tasks_individual_check check (ops_id is not null or (not needs_client and not client_visible and portal_stage_id is null));

-- who can get an individual task: the technical team, yourself, and (from the technical manager / admin) the account managers
create or replace function app._solo_assignee(p_emp uuid) returns boolean
language sql stable security definer set search_path to 'public','app' as $function$
  select app._tech_role(p_emp)
      or (p_emp = app.me() and app.role_code() in ('operations_manager','account_manager'))
      or ((app.is_super() or app.role_code() = 'operations_manager')
          and exists (select 1 from users u join roles r on r.id = u.role_id where u.id = p_emp and u.is_active and r.code in ('account_manager','operations_manager')))
$function$;

create or replace function app.task_assignees_solo()
returns table(id uuid, full_name text, role_name text, open_tasks integer, role_code text)
language sql stable security definer set search_path to 'public','app' as $function$
  select e.id, e.full_name, r.name_ar, (select count(*)::int from tasks t where t.assignee_id = e.id and t.status not in ('approved','cancelled')), r.code
    from employees e join users u on u.id = e.id join roles r on r.id = u.role_id
   where app.has_perm('tasks.manage') and app._solo_assignee(e.id)
   order by (e.id = app.me()) desc, r.name_ar, e.full_name
$function$;

create or replace function app.task_save_solo(p_task uuid, p jsonb) returns uuid
language plpgsql security definer set search_path to 'public','app' as $function$
declare t tasks; v_id uuid; v_as uuid := nullif(p->>'assignee','')::uuid; v_title text := btrim(coalesce(p->>'title',''));
        v_start date := nullif(p->>'start_date','')::date; v_due date := nullif(p->>'due_date','')::date; v_est numeric := nullif(p->>'estimated_hours','')::numeric;
        v_pri text := coalesce(nullif(p->>'priority',''), 'normal'); v_new boolean := p_task is null;
begin
  if not (app.has_perm('tasks.manage') and (app.is_super() or app.role_code() in ('operations_manager','account_manager'))) then
    raise exception 'not allowed' using errcode = '42501'; end if;
  if length(v_title) < 2 then raise exception 'task title required'; end if;
  if v_start is not null and v_due is not null and v_due < v_start then raise exception 'due date is before start date'; end if;
  if not v_new then
    select * into t from tasks where id = p_task and ops_id is null for update;
    if not found or not app._task_can_manage(t.created_by) then raise exception 'not found or no access' using errcode = '42501'; end if;
    if t.status in ('approved','cancelled') then raise exception 'task is closed'; end if;
  end if;
  if v_as is null or (v_as is distinct from t.assignee_id and not app._solo_assignee(v_as)) then raise exception 'invalid assignee'; end if;
  if v_new then
    insert into tasks(ops_id, title, description, assignee_id, created_by, priority, start_date, due_date, estimated_hours)
    values (null, v_title, nullif(btrim(p->>'description'),''), v_as, app.me(), v_pri, v_start, v_due, v_est) returning id into v_id;
  else
    v_id := t.id;
    if t.assignee_id <> v_as then update task_time_logs set ended_at = now() where task_id = t.id and ended_at is null; end if;
    update tasks set title = v_title, description = nullif(btrim(p->>'description'),''), assignee_id = v_as, priority = v_pri,
           start_date = v_start, due_date = v_due, estimated_hours = v_est,
           status = case when t.assignee_id <> v_as and t.status in ('in_progress','paused') then 'todo' else t.status end, updated_at = now() where id = t.id;
  end if;
  if v_as <> app.me() and (v_new or t.assignee_id <> v_as) then
    perform app._notify(v_as, 'task_new', 'تاسك جديد', v_title || ' — تاسك فردي', '/tasks/' || v_id, 'tasknew:' || v_id || ':' || v_as);
  end if;
  return v_id;
end $function$;

-- existing task functions: for an individual task the creator stands where the client's account manager stands
do $patch$
declare d text; d0 text; f text; a text := 'select * into o from client_operations where id = t.ops_id;';
        am text := '(case when t.ops_id is null then t.created_by else o.account_manager_id end)';
begin
  foreach f in array array['app.task_submit(uuid,text,text)','app.task_review(uuid,boolean,text)','app.task_comment(uuid,text)',
                           'app.task_attach(uuid,text,text,bytea)','app.task_mark_done(uuid,text)'] loop
    d0 := replace(pg_get_functiondef(f::regprocedure), E'\r', '');
    continue when position('if t.ops_id is null' in d0) > 0;
    d := replace(d0, a, a || E'\n  if t.ops_id is null then o.account_manager_id := t.created_by; end if;   -- individual task');
    if d = d0 then raise exception 'anchor not found: %', f; end if;
    execute d;
  end loop;

  foreach f in array array['app.task_get(uuid)','app.task_list(text,uuid)','app.attachment_get(uuid)'] loop
    d0 := replace(pg_get_functiondef(f::regprocedure), E'\r', '');
    continue when position('t.ops_id is null' in d0) > 0;
    d := replace(d0, 'from tasks t join client_operations o on o.id = t.ops_id', 'from tasks t left join client_operations o on o.id = t.ops_id');
    if d = d0 then raise exception 'join anchor not found: %', f; end if;
    d := replace(d, ' join clients cl on cl.id = o.client_id', ' left join clients cl on cl.id = o.client_id');
    d := replace(d, 'app._task_visible(o.account_manager_id,', 'app._task_visible(' || am || ',');
    d := replace(d, 'app._task_can_manage(o.account_manager_id)', 'app._task_can_manage(' || am || ')');
    d := replace(d, 'o.account_manager_id = app.me()', am || ' = app.me()');
    d := replace(d, '''client_name'', cl.name', '''client_name'', coalesce(cl.name, ''تاسك فردي'')');
    d := replace(d, 'select t.id, t.ops_id, cl.name,', 'select t.id, t.ops_id, coalesce(cl.name, ''تاسك فردي''),');
    execute d;
  end loop;

  d0 := replace(pg_get_functiondef('app.daily_report_my_tasks()'::regprocedure), E'\r', '');
  if position('left join client_operations' in d0) = 0 then
    d := replace(replace(d0, 'join client_operations o', 'left join client_operations o'), 'select t.id, t.title, c.name,', 'select t.id, t.title, coalesce(c.name, ''تاسك فردي''),');
    if d = d0 then raise exception 'anchor not found: daily_report_my_tasks'; end if;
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
