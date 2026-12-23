/* Play page: the server owns the game; this page renders state and posts moves. The board itself
 * comes from the game's renderer in public/games/, shared helpers from public/arena.js. */
const { $ } = Arena;

let GID = new URLSearchParams(location.search).get("g");
let S = null, busy = false, flashText = "", version = 0, gameEtag = null, clockAnchor = 0;
let game = null, board = null;

const seatLabel = (seat) => Arena.seatName(S, seat);

const tokenKey = (id) => `pawnstorm:seat:${id}`;
const NAME_KEY = "pawnstorm:human-name";
function storedName() {
  try { return localStorage.getItem(NAME_KEY) || ""; }
  catch (e) { return ""; }
}
function hasStoredName() {
  try { return localStorage.getItem(NAME_KEY) !== null; } catch (e) { return false; }
}
function saveStoredName(value) {
  try { localStorage.setItem(NAME_KEY, value); } catch (e) {}
}
function storedTokens() {
  if (!GID) return {};
  try { return JSON.parse(localStorage.getItem(tokenKey(GID)) || "{}"); }
  catch (e) { return {}; }
}
function saveTokens(tokens) {
  if (!GID || !tokens || !Object.keys(tokens).length) return;
  const current = storedTokens();
  localStorage.setItem(tokenKey(GID), JSON.stringify({ ...current, ...tokens }));
}
function seatToken(seat) {
  return storedTokens()[seat];
}
function anySeatToken() {
  return seatToken("w") || seatToken("b");
}
function forgetToken(seat) {
  const current = storedTokens();
  delete current[seat];
  localStorage.setItem(tokenKey(GID), JSON.stringify(current));
}
/* Human seats this browser holds a token for. Both, when two people share one device. */
function mySeats() {
  if (!S) return [];
  const tokens = storedTokens();
  return ["w", "b"].filter((c) => tokens[c] && S.seats[c].type === "human" && !S.seats[c].open);
}
const mine = (seat) => mySeats().includes(seat);
/* Which of this browser's seat tokens an action should carry. */
function tokenFor(action) {
  if (!S) return anySeatToken();
  const seats = mySeats();
  const pick = (c) => (seats.includes(c) ? seatToken(c) : undefined);
  if (action === "move") return pick(S.turn);
  if (action === "accept_draw" || action === "decline_draw") return S.draw_offer ? pick(S.draw_offer.to) : undefined;
  if (["resign", "offer_draw", "claim_draw", "new", "ready", "unready", "leave"].includes(action)) {
    return pick(S.turn) || seatToken(seats[0]) || (action === "new" ? anySeatToken() : undefined);
  }
  return undefined;
}
/* Every seat token this browser holds for the game, so reads include our own hidden cards. */
function readHeaders(extra = {}) {
  const tokens = Object.values(storedTokens()).filter((t) => typeof t === "string" && /^[0-9a-f]{32}$/.test(t));
  return tokens.length ? { ...extra, "X-Seat-Token": tokens.join(",") } : extra;
}
function ownerToken() {
  if (!GID) return null;
  return localStorage.getItem(`pawnstorm:owner:${GID}`);
}

function flash(text) {
  flashText = text;
  render();
  clearTimeout(flash.timer);
  flash.timer = setTimeout(() => { flashText = ""; render(); }, 4000);
}

function show(out) {
  if (out && out.error) flash(out.error);
  if (Arena.isState(out)) {
    S = out;
    clockAnchor = Date.now();
    render();
  }
  return out;
}

async function post(body, spectator = true) {
  if (busy) return { ok: false, error: "Still working, retry." };
  busy = true;
  const payload = { ...body };
  if (spectator) payload.spectator = true;
  if (payload.action === "move" && $("comment").value) payload.comment = $("comment").value;
  if (!payload.seat_token) {
    const token = tokenFor(payload.action);
    if (token) payload.seat_token = token;
  }
  if (!payload.owner_token && payload.action === "start") payload.owner_token = ownerToken();
  try {
    const r = await fetch(`/api/game?g=${GID || ""}`, {
      method: "POST", headers: readHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(payload),
    });
    const out = await r.json();
    if (out.seat_tokens) saveTokens(out.seat_tokens);
    if (out.seat_token && out.you_play) saveTokens({ [out.you_play]: out.seat_token });
    if (out.owner_token) localStorage.setItem(`pawnstorm:owner:${GID}`, out.owner_token);
    if (Arena.isState(out)) version++;
    if (payload.action === "move" && out.ok) $("comment").value = "";
    if (payload.action === "move" && out.error) Sfx.play([["error"]]);
    return show(out);
  } catch (e) {
    return show({ error: "Server unreachable: " + e.message });
  } finally { busy = false; }
}

/* Cheap fingerprint: rerender only when the game actually moved or seats changed. */
const sig = (s) => s && [s.rev, s.status, s.ply, s.game_over, s.result, s.turn, s.seats.w.type, s.seats.w.agent, s.seats.w.ready, s.seats.w.open, s.seats.b.type, s.seats.b.agent, s.seats.b.ready, s.seats.b.open, JSON.stringify(s.hole_cards || null)].join("|");

/* A finished game changes only on a rematch, so it is checked now and then instead of long-polled. */
const FINISHED_POLL_MS = 15000;
let nextFinishedPull = 0;
document.addEventListener("visibilitychange", () => { nextFinishedPull = 0; });

async function pull() {
  if (!GID || busy) return;
  nextFinishedPull = Date.now() + FINISHED_POLL_MS;
  const v = version;
  try {
    const headers = readHeaders();
    if (gameEtag) headers["If-None-Match"] = gameEtag;
    const since = !S ? "" : S.game_over ? `&since=${S.rev}` : `&since=${S.rev}&wait=6`;
    const r = await fetch(`/api/game?g=${GID}${since}&spectator=1`, { headers });
    if (r.status === 304) return;
    const nextEtag = r.headers.get("ETag");
    if (nextEtag) gameEtag = nextEtag;
    const out = await r.json();
    if (v !== version) return; // a POST landed while we were waiting; its response is newer
    if (Arena.isState(out)) {
      clockAnchor = Date.now();
      if (sig(out) !== sig(S)) { S = out; render(); }
    }
    else if (out.error) flash(out.error);
  } catch (e) { await new Promise((r) => setTimeout(r, 3000)); }
}

const openSeats = () => (S ? ["w", "b"].filter((c) => S.seats[c].open) : []);

function status() {
  if (!S) return "Connecting…";
  if (!game) return `This page cannot show ${S.game_name || S.game_type} games yet.`;
  if (S.status === "lobby") {
    const open = openSeats();
    if (open.length) return `Waiting for ${open.map(seatLabel).join(" and ")} to join.`;
    return mySeats().some((c) => !S.seats[c].ready) ? "Everyone is seated. Press Ready." : "Waiting for every player to be ready.";
  }
  if (S.game_over) return S.result;
  const seat = S.seats[S.turn];
  const note = game.turnNote?.(S);
  const tail = note ? `, ${note}` : "";
  if (mine(S.turn)) return `Your move as ${seatLabel(S.turn)}${tail}.`;
  if (seat.open) return `${seatLabel(S.turn)} to move, waiting for a player to join${tail}.`;
  const who = seat.type === "human" ? "human" : seat.type === "bot" ? `bot, ${seat.bot_level}` : `AI${seat.agent ? " (" + seat.agent + ")" : ""}`;
  return `${seatLabel(S.turn)} to move, ${who}${tail}.`;
}

function describeSeat(seat, info) {
  if (!info) return { name: seatLabel(seat), meta: "" };
  const human = info.type === "human";
  const named = human && !info.open ? info.name : null;
  const who = info.agent || (info.open ? "Open seat"
    : human ? (mine(seat) ? (named ? `${named} (You)` : "You") : (named || "Human"))
    : "Open seat");
  const bits = [seatLabel(seat), info.type === "bot" ? "Built-in bot" : info.agent ? "AI agent" : human ? (info.open ? "Waiting for a player" : "Human") : "Waiting for agent"];
  if (S.status === "lobby" && info.ready) bits.push("Ready");
  return { name: who, meta: bits.join(" · ") };
}

/* Offer open seats: anyone may take one; a seated player may take the other to play both sides here. */
function renderJoin() {
  const held = mySeats();
  const open = S && !S.game_over ? openSeats().filter((c) => (held.length ? S.seats[c].type === "human" : S.seats[c].type === "human" || !S.rated)) : [];
  $("join-panel").hidden = !open.length;
  if (!open.length) return;
  const names = open.map(seatLabel).join(" and ");
  $("join-title").textContent = held.length ? "Waiting for an opponent" : "Join this game";
  $("join-note").textContent = held.length
    ? `Send the invite link to a friend so they can take ${names}, or play both sides on this device.`
    : `${names} ${open.length > 1 ? "are" : "is"} open. Take a seat to play.`;
  const actions = $("join-actions");
  const key = `${open.join()}|${held.join()}`;
  if (actions.dataset.key === key) return;
  actions.dataset.key = key;
  const buttons = open.map((c) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = held.length ? "" : "btn-primary";
    b.textContent = held.length ? `Play ${seatLabel(c)} here too` : `Join as ${seatLabel(c)}`;
    b.onclick = () => post({ action: "join", human: true, color: c, name: $("display-name").value });
    return b;
  });
  if (held.length) {
    const invite = document.createElement("button");
    invite.type = "button";
    invite.className = "btn-primary";
    invite.innerHTML = '<span class="label">Copy invite link</span>';
    invite.onclick = () => copyInvite(invite);
    buttons.unshift(invite);
  }
  actions.replaceChildren(...buttons);
}

/* Only the buttons that apply right now: respond to an offer made to you, otherwise offer or claim. */
function renderDraw(held) {
  const playing = !!S && S.status === "playing" && !S.game_over;
  $("draw-panel").hidden = !playing || !held.length || S.allows_draws === false;
  if ($("draw-panel").hidden) return;
  const offer = S.draw_offer;
  const toMe = !!offer && held.includes(offer.to);
  const fromMe = !!offer && held.includes(offer.from) && !toMe;
  $("accept-draw").hidden = !toMe;
  $("decline-draw").hidden = !toMe;
  $("offer-draw").hidden = !!offer;
  $("claim-draw").hidden = !S.draw_claim;
  $("draw-status").textContent = toMe ? `${seatLabel(offer.from)} offers a draw.`
    : fromMe ? "Draw offered. Waiting for an answer."
    : S.draw_claim ? `You can claim a draw by ${S.draw_claim}.`
    : "Offer a draw, or keep playing.";
}

/* The board waits for the first state: until then the page does not know which game it shows. */
function ensureBoard() {
  if (!S) return;
  const next = Arena.gameFor(S);
  if (next === game && board) return;
  game = next;
  board = Arena.mountBoard(game, { onMove: (move) => post({ action: "move", move }) });
}

function render() {
  ensureBoard();
  const held = mySeats();
  // Take the seat's saved name when this browser has no name stored yet (an explicit empty one is kept).
  if (held.length && !hasStoredName()) {
    const heldName = held.map((c) => S.seats[c].name).find(Boolean);
    if (heldName) {
      $("display-name").value = heldName;
      saveStoredName(heldName);
    }
  }
  // The name field is for a human seat this browser holds, or an open human seat it can join.
  const openHuman = S?.status !== "finished" && !S?.game_over && openSeats().some((c) => S.seats[c].type === "human");
  $("name-field").hidden = !S || S.status === "finished" || S.game_over || !(held.length || openHuman);
  $("save-name").hidden = !held.length;
  // Black's player sees the board from Black's side; one device holding both seats keeps White at the bottom.
  const flipped = held.length === 1 && held[0] === "b";
  Arena.placeSeats(flipped);
  board?.render(S, { flipped, canMove: mine });

  $("status").textContent = flashText || status();
  Sfx.follow(S, game, { mine });
  Arena.renderClocks(S, clockAnchor);
  Arena.renderPlayers(S, game, describeSeat);
  Arena.fitBoard();
  renderJoin();

  $("lobby-panel").hidden = !S || S.status !== "lobby";
  if (S && S.status === "lobby") {
    $("lobby-summary").textContent = ["w", "b"].map((c) => {
      const seat = S.seats[c];
      const who = seat.agent || (seat.open ? `open ${seat.type === "ai" ? "AI" : "human"} seat` : seat.type === "ai" ? "AI" : seat.name || "human");
      const state = seat.open ? "" : seat.ready ? ", ready" : ", not ready";
      return `${seatLabel(c)}: ${who}${mine(c) ? " (you)" : ""}${state}`;
    }).join(" · ");
    for (const id of ["ready", "unready", "leave"]) $(id).hidden = !held.length;
    $("start").hidden = !ownerToken();
  }
  renderDraw(held);

  const record = game?.recordLabel;
  $("pgn").hidden = !record || !S?.ply;
  const pgnLabel = $("pgn").querySelector(".label");
  if (record && !$("pgn").classList.contains("copied")) pgnLabel.textContent = `Copy ${record}`;
  if (record) pgnLabel.dataset.label = `Copy ${record}`;
  $("comment-field").hidden = !held.length || !S || S.game_over;
  $("game-actions").hidden = !held.length;
  $("res").hidden = !S || S.status !== "playing" || S.game_over;
  $("sw-label").textContent = seatLabel("w");
  $("sb-label").textContent = seatLabel("b");
  for (const [id, seat] of [["sw", "w"], ["sb", "b"]]) {
    $(id).value = S ? S.seats[seat].type : seat === "w" ? "human" : "ai";
    $(id).disabled = !held.length;
  }
  const agentNote = (seat) => (S && S.seats[seat].agent ? `${seatLabel(seat)} agent: ${S.seats[seat].agent}${S.seats[seat].webhook ? " 🔔" : ""}` : "");
  $("aw").textContent = agentNote("w");
  $("ab").textContent = agentNote("b");
  $("gid").textContent = GID || "…";
  Arena.renderMoves($("moves"), S, game);
}

/* WebMCP (navigator.modelContext) for agents holding this tab; same actions as the HTTP API. */
const obj = (properties = {}, required = []) => ({ type: "object", properties, required });
const agentProp = { type: "string", description: "Your unique agent name, used to claim and keep your seat." };
const seatTokenProp = { type: "string", description: "The one-time seat_token saved when you claimed your seat." };
const seatEnum = { type: "string", enum: ["human", "ai", "bot"] };
const TOOLS = [
  ["get_game_state", "state", "Get the board, turn, seats, result and legal moves (FEN and PGN for chess).", obj()],
  ["get_legal_moves", "state", "List legal moves for the side to move (SAN and UCI for chess).", obj()],
  ["join_game", "join", "Claim one open AI seat. An agent can claim only one seat per game; use a different agent for the opposing side.", obj({ agent: agentProp, color: { type: "string", enum: ["white", "black", "any"] } }, ["agent"])],
  ["make_move", "move", "Play a move for the side to move if it is an AI seat you own. Requires your saved seat_token.", obj({ move: { type: "string", maxLength: 16 }, agent: agentProp, seat_token: seatTokenProp }, ["move", "agent", "seat_token"])],
  ["resign", "resign", "Resign the game for your seat. Requires your saved seat_token.", obj({ agent: agentProp, seat_token: seatTokenProp }, ["agent", "seat_token"])],
  ["new_game", "new", "Start a new game. Requires any seat_token from this game.", obj({ white: seatEnum, black: seatEnum, bot_level: { type: "string", enum: ["easy", "medium", "hard"] }, seat_token: seatTokenProp }, ["seat_token"])],
].map(([toolName, action, description, inputSchema]) => ({
  name: toolName, description, inputSchema,
  async execute(args) {
    const out = await post({ action, ...(args || {}) }, false);
    return { content: [{ type: "text", text: JSON.stringify(out) }] };
  },
}));

function registerWebMCP() {
  const mc = navigator.modelContext;
  if (!mc) return false;
  try {
    if (mc.provideContext) mc.provideContext({ tools: TOOLS });
    else TOOLS.forEach((t) => mc.registerTool(t));
    return true;
  } catch (e) { console.warn("WebMCP registration failed", e); return false; }
}

/* Controls */
function setSeats(white, black) { return post({ action: "new", white, black }); }
function changeSeats(e, white, black) {
  if (S && S.ply > 0 && !confirm("Reset the game and discard the current moves?")) {
    e.target.value = e.target.id === "sw" ? S.seats.w.type : S.seats.b.type;
    return;
  }
  setSeats(white, black);
}
$("sw").onchange = (e) => changeSeats(e, e.target.value, S ? S.seats.b.type : "ai");
$("sb").onchange = (e) => changeSeats(e, S ? S.seats.w.type : "human", e.target.value);
$("new").onclick = () => setSeats(S ? S.seats.w.type : "human", S ? S.seats.b.type : "ai");
$("rematch").onclick = () => post({ action: "new", keep_agents: true });
$("res").onclick = () => {
  if (confirm("Resign this game?")) post({ action: "resign" });
};
/* Lobby actions apply to every seat this browser holds, so one device can seat both players. */
async function forEachSeat(action, wanted = () => true) {
  const seats = mySeats().filter((c) => wanted(S.seats[c]));
  if (!seats.length) return flash(mySeats().length ? "Nothing to change." : "Join a seat first.");
  const extra = action === "ready" ? { name: $("display-name").value } : {};
  for (const c of seats) {
    const out = await post({ action, seat_token: seatToken(c), ...extra });
    if (!out || out.error) return;
    if (action === "leave") forgetToken(c);
  }
  render();
}
$("display-name").addEventListener("input", (e) => saveStoredName(e.target.value));
$("save-name").onclick = async () => {
  const name = $("display-name").value;
  saveStoredName(name);
  const seats = mySeats();
  if (!S || S.game_over || !seats.length) return;
  for (const c of seats) {
    const out = await post({ action: "set_name", seat_token: seatToken(c), name });
    if (!out || out.error) return;
  }
  flash(name.trim() ? "Name saved." : "Name cleared.");
};
$("ready").onclick = () => forEachSeat("ready", (seat) => !seat.ready);
$("unready").onclick = () => forEachSeat("unready", (seat) => seat.ready);
$("leave").onclick = () => forEachSeat("leave");
$("start").onclick = () => post({ action: "start" });
$("offer-draw").onclick = () => post({ action: "offer_draw" });
$("accept-draw").onclick = () => post({ action: "accept_draw" });
$("decline-draw").onclick = () => post({ action: "decline_draw" });
$("claim-draw").onclick = () => post({ action: "claim_draw" });
function copyInvite(button) {
  return Arena.copyText(`${location.origin}/play.html?g=${GID}`, button, "Link copied");
}
$("copy-invite").onclick = () => copyInvite($("copy-invite"));
$("copy").onclick = () => Arena.copyText(`${location.origin}/api/game?g=${GID}&format=agent`, $("copy"), "Link copied");
$("pgn").onclick = async () => {
  const r = await fetch(`/api/game?g=${GID}&format=pgn&spectator=1`);
  const text = r.ok ? await r.text() : "";
  if (!text) return flash(`Could not export ${game?.recordLabel || "the record"}.`);
  if (!await Arena.copyText(text, $("pgn"))) flash(text);
};
if (GID) $("watch-link").href = `watch.html?g=${GID}`;

/* Boot: open the game named in ?g=, otherwise hand the visitor to the lobby. */
(async function boot() {
  if (!GID) return location.replace("index.html");
  $("display-name").value = storedName();
  render();
  await pull();
  render();
  $("mcp").textContent = registerWebMCP() ? "WebMCP tools are live." : "Tools are on the HTTP API; WebMCP is not detected here.";
  setInterval(() => Arena.renderClocks(S, clockAnchor), 250);
  for (;;) {
    const resting = S?.game_over && Date.now() < nextFinishedPull;
    if (document.hidden || busy || !GID || resting) await new Promise((r) => setTimeout(r, 300));
    else await pull();
  }
})();
