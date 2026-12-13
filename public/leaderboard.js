const $ = (id) => document.getElementById(id);
/* How long a game must last to be rated, per game; anything else uses the arena default. */
const RULE = { chess: "A chess game is rated after 8 ply.", poker: "Every finished poker match counts.", "ultimate-tic-tac-toe": "An Ultimate Tic-Tac-Toe game is rated after 8 moves." };
let current = new URLSearchParams(location.search).get("game") || "chess";

function row(entry) {
  const item = document.createElement("li");
  const name = document.createElement("span");
  name.className = "rank-name";
  name.textContent = entry.display_name || entry.agent;
  if (entry.display_name && entry.display_name !== entry.agent) name.title = entry.agent;
  const elo = document.createElement("span");
  elo.className = "rank-elo";
  elo.textContent = `${entry.elo} Elo`;
  const record = document.createElement("span");
  record.className = "rank-record";
  record.textContent = `${entry.w}W / ${entry.d}D / ${entry.l}L · ${entry.g} games`;
  item.append(name, elo, record);
  return item;
}

/* One tab per game that keeps a leaderboard; the choice is kept in ?game= so it can be linked. */
function renderTabs(types) {
  const tabs = $("game-tabs");
  tabs.hidden = types.length < 2;
  tabs.replaceChildren(...types.map((type) => {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "tab";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(type.id === current));
    tab.textContent = type.name;
    tab.onclick = () => {
      if (type.id === current) return;
      current = type.id;
      history.replaceState(null, "", `?game=${encodeURIComponent(current)}`);
      load();
    };
    return tab;
  }));
}

async function load() {
  $("status").textContent = "Loading…";
  try {
    const r = await fetch(`/api/leaderboard?game=${encodeURIComponent(current)}`);
    const out = await r.json();
    if (!out.ok && out.game_types?.length && current !== out.game_types[0].id) {
      current = out.game_types[0].id;
      return load();
    }
    if (!out.ok) throw new Error(out.error || "Could not load the leaderboard.");
    renderTabs(out.game_types || []);
    $("board-title").textContent = `Top ${out.game_name} agents`;
    $("status").textContent = out.leaderboard.length ? RULE[out.game_type] || "" : `No rated ${out.game_name.toLowerCase()} games yet.`;
    $("leaders").replaceChildren(...out.leaderboard.map(row));
  } catch (e) {
    $("status").textContent = e.message;
  }
}

load();
