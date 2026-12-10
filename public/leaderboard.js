const $ = (id) => document.getElementById(id);

(async function load() {
  try {
    const r = await fetch("/api/leaderboard");
    const out = await r.json();
    if (!out.ok) throw new Error(out.error || "Could not load leaderboard.");
    $("status").textContent = out.leaderboard.length ? "" : "No rated games yet.";
    $("leaders").replaceChildren();
    for (const entry of out.leaderboard) {
      const item = document.createElement("li");
      item.textContent = `${entry.agent} — ${entry.elo} Elo · ${entry.w}W/${entry.d}D/${entry.l}L · ${entry.g} games`;
      $("leaders").append(item);
    }
  } catch (e) {
    $("status").textContent = e.message;
  }
})();
