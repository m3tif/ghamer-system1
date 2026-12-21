-- 079: add the client's store link to the task list rows, so a tech sees it the moment a task arrives
-- (without opening the task). Rebuilds app.task_list with an extra store_url column.

drop function if exists app.task_list(text, uuid);
create or replace function app.task_list(p_scope text, p_ops uuid)
returns table(id uuid, ops_id uuid, client_name text, store_url text, title text, service_name text, assignee_id uuid, assignee_name text, role_name text, priority text, status text,
              start_date date, due_date date, estimated_hours numeric, minutes int, running boolean, late boolean, revisions int, created_by_name text,
              account_manager_name text, submitted_at timestamptz, created_at timestamptz)
language sql stable security definer set search_path = public, app as $function$
  select t.id, t.ops_id, cl.name,
         (select s.url_raw from client_stores s where s.client_id = cl.id order by s.created_at limit 1),
         t.title, sv.name_ar, t.assignee_id, app.emp_name(t.assignee_id),
         (select r.name_ar from users u join roles r on r.id = u.role_id where u.id = t.assignee_id), t.priority, t.status, t.start_date, t.due_date, t.estimated_hours,
         coalesce((select round(sum(extract(epoch from coalesce(l.ended_at, now()) - l.started_at)) / 60) from task_time_logs l where l.task_id = t.id), 0)::int,
         exists (select 1 from task_time_logs l where l.task_id = t.id and l.ended_at is null),
         (t.due_date is not null and t.due_date < app._today() and t.status not in ('approved','cancelled')), t.revisions, app.emp_name(t.created_by),
         app.emp_name(o.account_manager_id), t.submitted_at, t.created_at
    from tasks t join client_operations o on o.id = t.ops_id join clients cl on cl.id = o.client_id left join services sv on sv.code = t.service_code
   where app._task_visible(o.account_manager_id, t.assignee_id)
     and (p_scope is distinct from 'mine' or t.assignee_id = app.me())
     and (p_ops is null or t.ops_id = p_ops)
   order by case t.status when 'submitted' then 0 when 'changes_requested' then 1 when 'in_progress' then 2 when 'paused' then 3 when 'todo' then 4 else 9 end,
            t.due_date nulls last, t.created_at desc
   limit 1000
$function$;

revoke execute on all functions in schema app from public;
grant execute on all functions in schema app to ghamer_app;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'app' and p.proname like '\_%' loop
    execute format('revoke execute on function %s from ghamer_app', f.sig);
  end loop;
end $$;
grant execute on function app._tech_ops_role(text) to ghamer_app;
