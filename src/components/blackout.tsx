/** Full-screen loading screen shown instead of the app for an account in blackout. Looks like the system is busy. */
export function Blackout() {
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 9999, background: "#000", color: "#fff", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "18px", fontFamily: "system-ui, sans-serif" }}>
      <div style={{ width: 44, height: 44, border: "3px solid rgba(255,255,255,.18)", borderTopColor: "rgba(255,255,255,.85)", borderRadius: "50%", animation: "gh-spin 1s linear infinite" }} />
      <div dir="ltr" style={{ fontSize: 20, fontWeight: 500, letterSpacing: ".04em", opacity: .92 }}>Overloading<span style={{ animation: "gh-dots 1.4s steps(4,end) infinite" }}>…</span></div>
      <style>{"@keyframes gh-spin{to{transform:rotate(360deg)}}@keyframes gh-dots{0%{opacity:.2}50%{opacity:1}100%{opacity:.2}}"}</style>
    </div>
  );
}
