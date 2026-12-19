"use client";
import { useState } from "react";

/** Checklist of employees for setting one target for several at once. Submits checked ids as name="employees". */
export function TargetEmployeePicker({ employees }: { employees: { id: string; name: string; role: string }[] }) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const allOn = sel.size === employees.length && employees.length > 0;
  const toggle = (id: string) => setSel((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleAll = () => setSel(allOn ? new Set() : new Set(employees.map((e) => e.id)));
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-medium">الموظفون</span>
        <button type="button" onClick={toggleAll} className="text-xs font-medium text-burgundy-600 hover:underline">
          {allOn ? "إلغاء تحديد الكل" : "تحديد الكل"}
        </button>
      </div>
      <div className="max-h-56 space-y-1 overflow-auto rounded-lg border border-line p-2">
        {employees.map((e) => (
          <label key={e.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-burgundy-50">
            <input type="checkbox" name="employees" value={e.id} checked={sel.has(e.id)} onChange={() => toggle(e.id)} className="h-4 w-4 accent-burgundy-600" />
            <span className="font-medium">{e.name}</span>
            <span className="text-xs text-ink-500">· {e.role}</span>
          </label>
        ))}
      </div>
      <p className="mt-1.5 text-xs text-ink-500">{sel.size > 0 ? `محدّد: ${sel.size}` : "اختر موظف أو أكتر"}</p>
    </div>
  );
}
