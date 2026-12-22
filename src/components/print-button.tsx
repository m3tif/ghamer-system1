"use client";

/** Print the current page (used on the handoff breakdown sheet). Hidden from the printout itself. */
export function PrintButton({ label = "طباعة" }: { label?: string }) {
  return (
    <button type="button" onClick={() => window.print()}
      className="rounded-md border border-line bg-white px-3 py-1.5 text-sm font-medium hover:bg-cream print:hidden">🖨 {label}</button>
  );
}
