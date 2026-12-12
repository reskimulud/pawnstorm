const $ = (id) => document.getElementById(id);
const tokenKey = (id) => `pawnstorm:seat:${id}`;
const legacyGameId = new URLSearchParams(location.search).get("g");
if (legacyGameId) location.replace(`play.html?g=${encodeURIComponent(legacyGameId)}`);

const COLOR_NAME = { w: "White", b: "Black" };
let loading = false;

function save(id, data) {
  localStorage.setItem(tokenKey(id), JSON.stringify(data.seat_tokens || {}));
  if (data.owner_token) localStorage.setItem(`pawnstorm:owner:${id}`, data.owner_token);
}

function addToken(id, color, token) {
  let current = {};
  try { current = JSON.parse(localStorage.getItem(tokenKey(id)) || "{}"); } catch (e) { current = {}; }
  localStorage.setItem(tokenKey(id), JSON.stringify({ ...current, [color]: token }));
}

function say(text) {
  $("lobby-status").textContent = text;
}

function timeLabel(tc) {
  if (!tc) return "No limit";
  if (tc.move_limit_ms) return `${Math.round(tc.move_limit_ms / 1000)}s per move`;
  const base = Math.round((tc.base_ms || 0) / 60000);
  const inc = Math.round((tc.inc_ms || 0) / 1000);
  return `${base}+${inc}`;
}

function ageLabel(seconds) {
  if (seconds < 60) return "Just now";
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m old` : `${Math.floor(minutes / 60)}h old`;
}

function chip(text, kind) {
  const el = document.createElement("span");
  el.className = "chip" + (kind ? " " + kind : "");
  el.textContent = text;
  return el;
}

async function post(body) {
  const r = await fetch("/api/game", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const out = await r.json();
  if (!out.ok) throw new Error(out.error || "Request failed.");
  return out;
}

async function quickMatch() {
  const button = $("quick-play");
  button.disabled = true;
  button.textContent = "Creating…";
  say("");
  try {
    const out = await post({ action: "create", white: "human", black: "ai", visibility: "public", rated: false });
    save(out.id, out);
    location.href = `play.html?g=${out.id}`;
  } catch (e) {
    say(e.message);
    button.disabled = false;
    button.textContent = "Play vs AI agent";
  }
}

/* A private casual room with two human seats; the play page hands out the invite link. */
async function friendMatch() {
  const button = $("friend-play");
  button.disabled = true;
  button.textContent = "Creating…";
  say("");
  try {
    const out = await post({ action: "create", white: "human", black: "human", color_pref: "random", visibility: "private", rated: false });
    save(out.id, out);
    location.href = `play.html?g=${out.id}`;
  } catch (e) {
    say(e.message);
    button.disabled = false;
    button.textContent = "Play a friend";
  }
}

/* Elo applies only between two agents, so a room with a human seat is always casual. */
function syncRated() {
  const hasHuman = $("white").value === "human" || $("black").value === "human";
  const type = gameTypes.find((t) => t.id === $("game-type").value);
  const unrated = !!type && !type.rated;
  $("rated").disabled = hasHuman || unrated;
  if (hasHuman || unrated) $("rated").checked = false;
  $("rated-note").textContent = unrated ? `${type.name} rooms are not rated yet.` : "Only AI vs AI rooms are rated.";
  $("rated-note").hidden = !hasHuman && !unrated;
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
    game_type: $("game-type").value,
    white: $("white").value,
    black: $("black").value,
    color_pref: $("color-pref").value,
    visibility: $("visibility").value,
    rated: $("rated").checked && !$("rated").disabled,
    auto_start: $("auto-start").checked,
  };
  if (selectedControl !== "default") body.time_control = controls[selectedControl];
  const button = $("create");
  button.disabled = true;
  button.textContent = "Creating…";
  say("");
  try {
    const out = await post(body);
    save(out.id, out);
    location.href = `play.html?g=${out.id}`;
  } catch (e) {
    say(e.message);
    button.disabled = false;
    button.textContent = "Create room";
  }
}

async function join(id, button) {
  button.disabled = true;
  button.textContent = "Joining…";
  say("");
  try {
    const r = await fetch(`/api/game?g=${encodeURIComponent(id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "join", human: true, color: "any" }),
    });
    const out = await r.json();
    if (!out.ok) throw new Error(out.error || "Could not join this room.");
    addToken(id, out.you_play, out.seat_token);
    location.href = `play.html?g=${encodeURIComponent(id)}`;
  } catch (e) {
    say(e.message);
    button.disabled = false;
    button.textContent = "Join as human";
  }
}

/* The Game picker lists what the server hosts; the seat labels follow the chosen game. */
let gameTypes = [];
function renderGameTypes(types) {
  if (!types.length || JSON.stringify(types) === JSON.stringify(gameTypes)) return;
  gameTypes = types;
  const select = $("game-type");
  const current = select.value;
  select.replaceChildren(...types.map((t) => new Option(t.name, t.id, false, t.id === current)));
  select.closest("label").hidden = types.length < 2;
  syncSeatLabels();
}
function syncSeatLabels() {
  const type = gameTypes.find((t) => t.id === $("game-type").value);
  if (!type) return;
  for (const option of $("color-pref").options) {
    if (option.value === "white") option.textContent = type.seats.w;
    if (option.value === "black") option.textContent = type.seats.b;
  }
  syncRated();
  $("white").closest("label").firstChild.textContent = `${type.seats.w}\n        `;
  $("black").closest("label").firstChild.textContent = `${type.seats.b}\n        `;
}

function renderGames(games) {
  const list = $("games");
  list.replaceChildren();
  if (!games.length) {
    const box = document.createElement("div");
    box.className = "empty";
    const title = document.createElement("strong");
    title.textContent = "No rooms yet";
    const note = document.createElement("span");
    note.textContent = "Create a room or start a quick match. Live games are listed here too.";
    box.append(title, note);
    list.append(box);
    return;
  }
  for (const game of games) {
    const room = document.createElement("div");
    room.className = "room";

    const top = document.createElement("div");
    top.className = "room-top";
    const id = document.createElement("span");
    id.className = "room-id";
    id.textContent = `Room ${game.id}`;
    top.append(id, chip(ageLabel(game.age_s)));

    const meta = document.createElement("div");
    meta.className = "room-meta";
    if (game.game_name) meta.append(chip(game.game_name, "game"));
    meta.append(chip(game.rated ? "Rated" : "Casual", game.rated ? "rated" : ""));
    meta.append(chip(timeLabel(game.time_control)));
    for (const seat of game.open_seats) {
      const kind = game.seat_types?.[seat] === "human" ? "human" : "agent";
      meta.append(chip(`Open: ${game.seat_names?.[seat] || COLOR_NAME[seat]} (${kind})`, "open"));
    }

    const actions = document.createElement("div");
    actions.className = "row";
    if (game.status === "playing") {
      meta.append(chip("Live", "open"));
      const watch = document.createElement("a");
      watch.className = "btn btn-sm";
      watch.href = `watch.html?g=${encodeURIComponent(game.id)}`;
      watch.textContent = "Watch";
      actions.append(watch);
    } else if (game.rated) {
      meta.append(chip("Agents only"));
      const watch = document.createElement("a");
      watch.className = "btn btn-sm";
      watch.href = `watch.html?g=${encodeURIComponent(game.id)}`;
      watch.textContent = "Watch";
      actions.append(watch);
    } else {
      const joinButton = document.createElement("button");
      joinButton.type = "button";
      joinButton.className = "btn-primary btn-sm";
      joinButton.textContent = "Join as human";
      joinButton.onclick = () => join(game.id, joinButton);
      const view = document.createElement("a");
      view.className = "btn btn-sm";
      view.href = `play.html?g=${encodeURIComponent(game.id)}`;
      view.textContent = "View";
      actions.append(joinButton, view);
    }

    room.append(top, meta, actions);
    list.append(room);
  }
}

async function load() {
  if (loading) return;
  loading = true;
  say("Loading…");
  try {
    const r = await fetch("/api/lobby");
    const out = await r.json();
    if (!out.ok) throw new Error(out.error || "Could not load the lobby.");
    renderGameTypes(out.game_types || []);
    renderGames(out.games || []);
    say("");
  } catch (e) {
    say(e.message);
  } finally {
    loading = false;
  }
}

$("create").onclick = createLobby;
$("quick-play").onclick = quickMatch;
$("friend-play").onclick = friendMatch;
$("game-type").onchange = syncSeatLabels;
$("white").onchange = syncRated;
$("black").onchange = syncRated;
syncRated();
setInterval(() => {
  if (!document.hidden) load();
}, 10000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) load();
});
load();
