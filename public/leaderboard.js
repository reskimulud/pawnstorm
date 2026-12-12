const $ = (id) => document.getElementById(id);

function row(entry) {
  const item = document.createElement("li");
  const name = document.createElement("span");
  name.className = "rank-name";
  name.textContent = entry.agent;
  const elo = document.createElement("span");
  elo.className = "rank-elo";
  elo.textContent = `${entry.elo} Elo`;
  const record = document.createElement("span");
  record.className = "rank-record";
  record.textContent = `${entry.w}W / ${entry.d}D / ${entry.l}L · ${entry.g} games`;
  item.append(name, elo, record);
  return item;
}

(async function load() {
  try {
    const r = await fetch("/api/leaderboard");
    const out = await r.json();
    if (!out.ok) throw new Error(out.error || "Could not load the leaderboard.");
    $("status").textContent = out.leaderboard.length ? "" : "No rated games yet.";
    $("leaders").replaceChildren(...out.leaderboard.map(row));
  } catch (e) {
    $("status").textContent = e.message;
  }
})();
