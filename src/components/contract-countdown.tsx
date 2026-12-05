"use client";
import { useEffect, useState } from "react";

/** Live countdown to a contract's end (ms since epoch). Days + hh:mm:ss, ticking every second. */
export function ContractCountdown({ until }: { until: number }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => { setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  if (now == null) return <span className="font-mono text-lg font-bold tabular-nums opacity-0">00:00:00</span>;
  const left = Math.floor((until - now) / 1000);
  if (left <= 0) return <span className="text-sm font-extrabold text-bad">العقد خلص</span>;
  const d = Math.floor(left / 86400), h = Math.floor((left % 86400) / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  const tone = d < 3 ? "text-bad" : d < 7 ? "text-warn" : "text-[#1b2a41]";
  return (
    <span className={`flex items-baseline gap-2 ${tone}`} suppressHydrationWarning>
      {d > 0 && <span className="text-lg font-extrabold">{d === 1 ? "يوم" : d === 2 ? "يومين" : `${d} ${d <= 10 ? "أيام" : "يوم"}`}</span>}
      <span dir="ltr" className="font-mono text-lg font-bold tabular-nums">{p(h)}:{p(m)}:{p(s)}</span>
    </span>
  );
}
