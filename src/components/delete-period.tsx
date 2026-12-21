"use client";
import { useActionState } from "react";
import { deletePeriodAction } from "@/server/actions";

/** Small «حذف» button beside a contract period; asks before deleting. */
export function DeletePeriod({ periodId }: { periodId: string }) {
  const [state, action, pending] = useActionState(deletePeriodAction, {});
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="period_id" value={periodId} />
      <button type="submit" disabled={pending} className="rounded border border-bad/40 px-2 py-0.5 text-xs font-medium text-bad hover:bg-bad/5 disabled:opacity-50"
        onClick={(e) => { if (!window.confirm("تحذف المدة دي من السجل؟")) e.preventDefault(); }}>{pending ? "…" : "حذف"}</button>
      {state?.error && <span className="text-xs text-bad">{state.error}</span>}
    </form>
  );
}
