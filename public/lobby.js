const $ = (id) => document.getElementById(id);
const tokenKey = (id) => `pawnstorm:seat:${id}`;
const legacyGameId = new URLSearchParams(location.search).get("g");
if (legacyGameId) location.replace(`play.html?g=${encodeURIComponent(legacyGameId)}`);

function save(id, data) {
  localStorage.setItem(tokenKey(id), JSON.stringify(data.seat_tokens || {}));
  if (data.owner_token) localStorage.setItem(`pawnstorm:owner:${id}`, data.owner_token);
}

async function createLobby() {
  const controls = {
    none: null,
    "3+2": { base_ms: 180000, inc_ms: 2000 },
    "5+0": { base_ms: 300000, inc_ms: 0 },
    "10+0": { base_ms: 600000, inc_ms: 0 },
    "10+5": { base_ms: 600000, inc_ms: 5000 },
    step30: { base_ms: 30000, inc_ms: 0, move_limit_ms: 30000 },
  };
  const selectedControl = $("time-control").value;
  const body = {
    action: "create",
    white: $("white").value,
    black: $("black").value,
    color_pref: $("color-pref").value,
    visibility: $("visibility").value,
    rated: $("rated").checked,
    auto_start: $("auto-start").checked,
  };
  if (selectedControl !== "default") body.time_control = controls[selectedControl];
  const r = await fetch("/api/game", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const out = await r.json();
  if (!out.ok) return $("lobby-status").textContent = out.error || "Could not create lobby.";
  save(out.id, out);
  location.href = `play.html?g=${out.id}`;
}

async function join(id) {
  const r = await fetch(`/api/game?g=${id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "join", human: true, color: "any" }),
  });
  const out = await r.json();
  if (!out.ok) return $("lobby-status").textContent = out.error || "Could not join.";
  localStorage.setItem(tokenKey(id), JSON.stringify({ [out.you_play]: out.seat_token }));
  location.href = `play.html?g=${id}`;
}

async function load() {
  $("lobby-status").textContent = "Loading…";
  const r = await fetch("/api/lobby");
  const out = await r.json();
  $("games").replaceChildren();
  if (!out.ok) {
    $("lobby-status").textContent = out.error || "Could not load lobby.";
    return;
  }
  $("lobby-status").textContent = out.games.length ? "" : "No open games.";
  for (const game of out.games) {
    const card = document.createElement("div");
    card.className = "game";
    const title = document.createElement("strong");
    title.textContent = game.id;
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `Open: ${game.open_seats.join(", ")} · ${game.rated ? "Rated" : "Casual"} · ${game.age_s}s old`;
    const actions = document.createElement("div");
    actions.className = "row";
    const joinButton = document.createElement("button");
    joinButton.textContent = "Join as human";
    joinButton.onclick = () => join(game.id);
    const viewLink = document.createElement("a");
    viewLink.href = `play.html?g=${game.id}`;
    viewLink.textContent = "View";
    actions.append(joinButton, viewLink);
    card.append(title, meta, actions);
    $("games").append(card);
  }
}

$("create").onclick = createLobby;
load();
