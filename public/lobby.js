const $ = (id) => document.getElementById(id);
const tokenKey = (id) => `pawnstorm:seat:${id}`;
const NAME_KEY = "pawnstorm:human-name";
const humanName = () => {
  try { return localStorage.getItem(NAME_KEY) || ""; } catch (e) { return ""; }
};
const legacyGameId = new URLSearchParams(location.search).get("g");
if (legacyGameId) location.replace(`play.html?g=${encodeURIComponent(legacyGameId)}`);

const COLOR_NAME = { w: "White", b: "Black" };
let loading = false;

/* The room builder is a set of radio groups; read the checked one. */
const val = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value;
const seatKind = (value) => (value === "human" ? "Human" : value === "bot" ? `Bot (${val("bot-level") || "medium"})` : "AI");

/* "default" leaves the clock to the arena; "none" sends no limit (null). */
const TIME_CONTROLS = {
  "3+2": { base_ms: 180000, inc_ms: 2000 },
  "5+0": { base_ms: 300000, inc_ms: 0 },
  "10+0": { base_ms: 600000, inc_ms: 0 },
  "10+5": { base_ms: 600000, inc_ms: 5000 },
  step30: { base_ms: 30000, inc_ms: 0, move_limit_ms: 30000 },
};
const CONTROL_LABEL = { default: "Arena default", none: "No limit", step30: "30s per move" };
const controlLabel = (value) => CONTROL_LABEL[value] || value;

/* Drawn when a game ships no icon of its own. */
const FALLBACK_ICON = '<rect x="3.2" y="3.2" width="7.2" height="7.2" rx="1.4"/><rect x="13.6" y="3.2" width="7.2" height="7.2" rx="1.4"/><rect x="3.2" y="13.6" width="7.2" height="7.2" rx="1.4"/><rect x="13.6" y="13.6" width="7.2" height="7.2" rx="1.4"/>';

/* Icons are source-authored markup from the game modules, never user input. */
function gameIcon(markup) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.innerHTML = markup || FALLBACK_ICON;
  return svg;
}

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
    const body = { action: "create", game_type: val("game-type"), white: "human", black: "ai", visibility: "public", rated: false };
    if (humanName()) body.name = humanName();
    const out = await post(body);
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
    const body = { action: "create", game_type: val("game-type"), white: "human", black: "human", color_pref: "random", visibility: "private", rated: false };
    if (humanName()) body.name = humanName();
    const out = await post(body);
    save(out.id, out);
    location.href = `play.html?g=${out.id}`;
  } catch (e) {
    say(e.message);
    button.disabled = false;
    button.textContent = "Play a friend";
  }
}

/* A rated game is always recorded, so its switch is on and locked; otherwise it keeps the choice made. */
let recordChoice = false;
function syncRecord() {
  const rated = $("rated").checked && !$("rated").disabled;
  $("record-history").disabled = rated;
  $("record-history").checked = rated || recordChoice;
  $("record-note").hidden = !rated;
}

/* Elo applies only between two agents, so a room with a human seat is always casual. */
function syncRated() {
  const hasHuman = val("white") === "human" || val("black") === "human";
  const hasBot = val("white") === "bot" || val("black") === "bot";
  const type = gameTypes.find((t) => t.id === val("game-type"));
  const unrated = !!type && !type.rated;
  $("rated").disabled = hasHuman || hasBot || unrated;
  if (hasHuman || hasBot || unrated) $("rated").checked = false;
  $("rated-note").textContent = unrated ? `${type.name} rooms are not rated yet.` : "Only AI vs AI rooms are rated.";
  $("rated-note").hidden = !hasHuman && !hasBot && !unrated;
  syncRecord();
}

/* A game without a bot hides the Bot option; at most one seat can be a bot (the one just chosen wins). */
function syncBots(changed) {
  const type = gameTypes.find((t) => t.id === val("game-type")) || gameTypes[0];
  const available = !!type?.bot;
  for (const label of document.querySelectorAll(".bot-option")) label.hidden = !available;
  const reset = (name, value) => { document.querySelector(`input[name="${name}"][value="${value}"]`).checked = true; };
  if (!available) {
    if (val("white") === "bot") reset("white", "human");
    if (val("black") === "bot") reset("black", "ai");
  } else if (val("white") === "bot" && val("black") === "bot") {
    if (changed === "white") reset("black", "human"); else reset("white", "human");
  }
  $("bot-level-field").hidden = !(val("white") === "bot" || val("black") === "bot");
}

function updateSummary() {
  const type = gameTypes.find((t) => t.id === val("game-type"));
  if (!type) return;
  const rated = $("rated").checked && !$("rated").disabled;
  $("create-summary").textContent = [
    type.name,
    `${seatKind(val("white"))} vs ${seatKind(val("black"))}`,
    controlLabel(val("time-control")),
    val("visibility") === "private" ? "Private" : "Public",
    rated ? "Rated" : "Casual",
    $("record-history").checked ? "Recorded" : null,
  ].filter(Boolean).join(" · ");
}

async function createLobby() {
  const control = val("time-control");
  const body = {
    action: "create",
    game_type: val("game-type"),
    white: val("white"),
    black: val("black"),
    color_pref: val("color-pref"),
    visibility: val("visibility"),
    rated: $("rated").checked && !$("rated").disabled,
    record_history: $("record-history").checked,
    auto_start: $("auto-start").checked,
  };
  if (val("white") === "bot" || val("black") === "bot") body.bot_level = val("bot-level");
  if ((val("white") === "human" || val("black") === "human") && humanName()) body.name = humanName();
  if (control !== "default") body.time_control = control === "none" ? null : TIME_CONTROLS[control];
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
    const body = { action: "join", human: true, color: "any" };
    if (humanName()) body.name = humanName();
    const r = await fetch(`/api/game?g=${encodeURIComponent(id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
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
  const current = val("game-type");
  const keep = types.some((t) => t.id === current) ? current : types[0].id;
  gameTypes = types;
  $("game-types").replaceChildren(...types.map((type) => {
    const card = document.createElement("label");
    card.className = "pick";
    card.title = `${type.name}: ${type.seats.w} vs ${type.seats.b}`;
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "game-type";
    input.value = type.id;
    input.checked = type.id === keep;
    const name = document.createElement("span");
    name.textContent = type.name;
    const seats = document.createElement("small");
    seats.textContent = `${type.seats.w} · ${type.seats.b}`;
    card.append(input, gameIcon(type.icon), name, seats);
    return card;
  }));
  $("game-field").hidden = types.length < 2;
  $("hero-games").replaceChildren(...types.map((type) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "game-chip";
    button.dataset.game = type.id;
    button.title = `${type.name}: ${type.seats.w} vs ${type.seats.b}`;
    const name = document.createElement("span");
    name.textContent = type.name;
    button.append(gameIcon(type.icon), name);
    button.onclick = () => pickGame(type.id);
    return button;
  }));
  syncSeatLabels();
}

/* The hero strip and the room builder share one choice of game. */
function pickGame(id) {
  const input = document.querySelector(`input[name="game-type"][value="${CSS.escape(id)}"]`);
  if (!input || input.checked) return;
  input.checked = true;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function syncHeroGames() {
  const current = val("game-type");
  for (const button of $("hero-games").querySelectorAll(".game-chip[data-game]")) {
    button.setAttribute("aria-pressed", String(button.dataset.game === current));
  }
}

function syncSeatLabels(event) {
  const type = gameTypes.find((t) => t.id === val("game-type")) || gameTypes[0];
  if (!type) return;
  syncBots(event?.target?.name);
  $("seat-label-w").textContent = type.seats.w;
  $("seat-label-b").textContent = type.seats.b;
  $("pref-label-w").textContent = type.seats.w;
  $("pref-label-b").textContent = type.seats.b;
  $("seat-pref-field").hidden = val("white") !== "human" && val("black") !== "human";
  syncHeroGames();
  syncRated();
  updateSummary();
}

function emptyBox(titleText, noteText) {
  const box = document.createElement("div");
  box.className = "empty";
  const title = document.createElement("strong");
  title.textContent = titleText;
  const note = document.createElement("span");
  note.textContent = noteText;
  box.append(title, note);
  return box;
}

/* A room or replay row: the game's icon, a title line with a quieter second label, and the age. */
function roomRow(gameType, titleText, subText, subClass, age) {
  const room = document.createElement("div");
  room.className = "room has-icon";
  const icon = document.createElement("span");
  icon.className = "room-icon";
  icon.append(gameIcon(gameTypes.find((t) => t.id === gameType)?.icon));

  const top = document.createElement("div");
  top.className = "room-top";
  const title = document.createElement("div");
  title.className = "room-title";
  const name = document.createElement("span");
  name.className = "room-name";
  name.textContent = titleText;
  title.append(name);
  if (subText) {
    const sub = document.createElement("span");
    sub.className = subClass;
    sub.textContent = subText;
    title.append(sub);
  }
  top.append(title, chip(age));
  room.append(icon, top);
  return room;
}

function renderGames(games) {
  const list = $("games");
  $("rooms-count").textContent = String(games.length);
  $("rooms-count").hidden = !games.length;
  if (!games.length) {
    list.replaceChildren(emptyBox("No rooms yet", "Create a room or start a quick match. Live games are listed here too."));
    return;
  }
  list.replaceChildren();
  for (const game of games) {
    const room = roomRow(game.game_type, game.game_name || "Room", `#${game.id}`, "room-id", ageLabel(game.age_s));

    const meta = document.createElement("div");
    meta.className = "room-meta";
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

    room.append(meta, actions);
    list.append(room);
  }
}

/* Finished games whose room recorded its history, newest first; each opens as a replay. */
function resultText(entry) {
  if (entry.draw) return "Draw";
  const winner = entry.winner === "w" ? entry.white : entry.black;
  const seat = entry.seat_names?.[entry.winner] || COLOR_NAME[entry.winner];
  return `${winner?.agent || (winner?.type === "human" ? (winner?.name || "A human") : seat)} won`;
}

function playerText(entry, color) {
  const seat = color === "w" ? entry.white : entry.black;
  return seat?.agent || (seat?.type === "human" ? (seat?.name || "Human") : "Agent");
}

function renderHistory(entries) {
  const list = $("history");
  if (!entries.length) {
    list.replaceChildren(emptyBox("No recorded games yet", "Turn on Record history when you create a room. Rated games are always recorded."));
    return;
  }
  list.replaceChildren();
  for (const entry of entries) {
    const players = `${playerText(entry, "w")} vs ${playerText(entry, "b")}`;
    const room = roomRow(entry.game_type, players, entry.game_name, "room-sub", ageLabel(entry.age_s));

    const meta = document.createElement("div");
    meta.className = "room-meta";
    meta.append(chip(entry.rated ? "Rated" : "Casual", entry.rated ? "rated" : ""));
    meta.append(chip(`${entry.plies} moves`));
    meta.append(chip(resultText(entry)));

    const actions = document.createElement("div");
    actions.className = "row";
    const replay = document.createElement("a");
    replay.className = "btn btn-sm";
    replay.href = `watch.html?g=${encodeURIComponent(entry.id)}&replay=1&started=${entry.started_at}`;
    replay.textContent = "Replay";
    actions.append(replay);

    room.append(meta, actions);
    list.append(room);
  }
}

let loaded = false;
async function load() {
  if (loading) return;
  loading = true;
  if (!loaded) say("Loading…");
  try {
    const r = await fetch("/api/lobby");
    const out = await r.json();
    if (!out.ok) throw new Error(out.error || "Could not load the lobby.");
    renderGameTypes(out.game_types || []);
    renderGames(out.games || []);
    renderHistory(out.history || []);
    loaded = true;
    say("");
  } catch (e) {
    say(e.message);
  } finally {
    loading = false;
  }
}

$("record-history").addEventListener("change", () => {
  if (!$("record-history").disabled) recordChoice = $("record-history").checked;
});
$("create").onclick = createLobby;
$("quick-play").onclick = quickMatch;
$("friend-play").onclick = friendMatch;
$("create-room").addEventListener("change", syncSeatLabels);
for (const row of document.querySelectorAll(".endpoint")) {
  const code = row.querySelector("[data-endpoint]");
  const button = row.querySelector(".copy-endpoint");
  const label = button.getAttribute("aria-label");
  code.textContent = new URL(code.dataset.endpoint, location.origin).href;
  code.title = code.textContent;
  let reset;
  button.onclick = async () => {
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = "Copied";
      button.setAttribute("aria-label", `${label.replace(/^Copy the /, "")} copied`);
    } catch (e) {
      // No clipboard access: select the text so it can be copied by hand.
      getSelection().selectAllChildren(code);
      button.textContent = "Selected";
    }
    reset = setTimeout(() => {
      button.textContent = "Copy";
      button.setAttribute("aria-label", label);
    }, 1800);
  };
}
syncRated();
setInterval(() => {
  if (!document.hidden) load();
}, 10000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) load();
});
load();
