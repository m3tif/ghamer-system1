"use client";
import { useActionState } from "react";
import { deleteTargetAction } from "@/server/actions";

/** Small «حذف» button beside an employee's active target; asks before deleting. */
export function DeleteTarget({ employee, startsOn, name }: { employee: string; startsOn: string; name: string }) {
  const [state, action, pending] = useActionState(deleteTargetAction, {});
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="employee" value={employee} />
      <input type="hidden" name="starts_on" value={startsOn} />
      <button type="submit" disabled={pending} className="rounded border border-bad/40 px-2 py-0.5 text-xs font-medium text-bad hover:bg-bad/5 disabled:opacity-50"
        onClick={(e) => { if (!window.confirm(`تحذف تارجت «${name}»؟`)) e.preventDefault(); }}>{pending ? "…" : "حذف"}</button>
      {state?.error && <span className="text-xs text-bad">{state.error}</span>}
    </form>
  );
}
