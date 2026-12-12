/* Pawnstorm UI: the server owns the game; this page renders state and posts moves. */
const NAME = { w: "White", b: "Black" };
const GLYPH = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
const $ = (id) => document.getElementById(id);

let GID = new URLSearchParams(location.search).get("g");
let S = null, selected = null, busy = false, flashText = "", focusSq = "e2", version = 0, promo = null, gameEtag = null;
let clockAnchor = 0, flipped = false;

const tokenKey = (id) => `pawnstorm:seat:${id}`;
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
function seatToken(color) {
  return storedTokens()[color];
}
function anySeatToken() {
  return seatToken("w") || seatToken("b");
}
function forgetToken(color) {
  const current = storedTokens();
  delete current[color];
  localStorage.setItem(tokenKey(GID), JSON.stringify(current));
}
/* Human seats this browser holds a token for. Both, when two people share one device. */
function mySeats() {
  if (!S) return [];
  const tokens = storedTokens();
  return ["w", "b"].filter((c) => tokens[c] && S.seats[c].type === "human" && !S.seats[c].open);
}
const mine = (color) => mySeats().includes(color);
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
function ownerToken() {
  if (!GID) return null;
  return localStorage.getItem(`pawnstorm:owner:${GID}`);
}

function flash(text) {
  flashText = text;
  render();
  setTimeout(() => { flashText = ""; render(); }, 4000);
}

const show = (out) => {
  if (out && out.error) flash(out.error);
  if (out && out.fen) {
    S = out;
    clockAnchor = Date.now();
    selected = null;
    render();
  }
  return out;
};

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
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    const out = await r.json();
    if (out.seat_tokens) saveTokens(out.seat_tokens);
    if (out.seat_token && out.you_play) saveTokens({ [out.you_play]: out.seat_token });
    if (out.owner_token) localStorage.setItem(`pawnstorm:owner:${GID}`, out.owner_token);
    if (out.fen) version++;
    if (payload.action === "move") $("comment").value = "";
    return show(out);
  } catch (e) {
    return show({ error: "Server unreachable: " + e.message });
  } finally { busy = false; }
}

/* Cheap fingerprint: rerender only when the game actually moved or seats changed. */
const sig = (s) => s && [s.rev, s.status, s.ply, s.game_over, s.result, s.turn, s.seats.w.type, s.seats.w.agent, s.seats.w.ready, s.seats.w.open, s.seats.b.type, s.seats.b.agent, s.seats.b.ready, s.seats.b.open].join("|");

async function pull() {
  if (!GID || busy) return;
  const v = version;
  try {
    const headers = {};
    if (gameEtag) headers["If-None-Match"] = gameEtag;
    const r = await fetch(`/api/game?g=${GID}${S ? `&since=${S.rev}&wait=6` : ""}&spectator=1`, { headers });
    if (r.status === 304) return;
    const nextEtag = r.headers.get("ETag");
    if (nextEtag) gameEtag = nextEtag;
    const out = await r.json();
    if (v !== version) return; // a POST landed while we were waiting; its response is newer
    if (out.fen) {
      clockAnchor = Date.now();
      if (sig(out) !== sig(S)) { S = out; render(); }
    }
    else if (out.error) flash(out.error);
  } catch (e) { await new Promise((r) => setTimeout(r, 3000)); }
}

/* FEN -> 8x8, rank 8 first. */
function parse(fen) {
  return fen.split(" ")[0].split("/").map((rank) => {
    const cells = [];
    for (const ch of rank) {
      if (ch >= "1" && ch <= "8") for (let i = 0; i < +ch; i++) cells.push(null);
      else cells.push({ color: ch === ch.toUpperCase() ? "w" : "b", type: ch.toLowerCase() });
    }
    return cells;
  });
}

const START_COUNT = { q: 1, r: 2, b: 2, n: 2, p: 8 };

/* Pieces each side has captured: starting material minus what the enemy still has. */
function capturedBy(fen) {
  const live = { w: {}, b: {} };
  for (const row of parse(fen)) for (const p of row) if (p) live[p.color][p.type] = (live[p.color][p.type] || 0) + 1;
  const out = { w: [], b: [] };
  for (const color of ["w", "b"]) {
    const enemy = color === "w" ? "b" : "w";
    for (const type of ["q", "r", "b", "n", "p"]) {
      const missing = Math.max(0, START_COUNT[type] - (live[enemy][type] || 0));
      for (let i = 0; i < missing; i++) out[color].push({ color: enemy, type });
    }
  }
  return out;
}

function fillCoords(id, text) {
  const el = $(id);
  if (!el || el.dataset.value === text) return;
  el.dataset.value = text;
  el.replaceChildren(...[...text].map((ch) => {
    const span = document.createElement("span");
    span.textContent = ch;
    return span;
  }));
}

function renderCaptured() {
  const caps = S ? capturedBy(S.fen) : { w: [], b: [] };
  for (const color of ["w", "b"]) {
    const el = $(`cap-${color}`);
    if (!el) continue;
    el.replaceChildren(...caps[color].map((p) => {
      const glyph = document.createElement("i");
      glyph.className = p.color;
      glyph.textContent = GLYPH[p.type] + "\uFE0E";
      return glyph;
    }));
  }
}

/* Fill the viewport height with the board, shrinking only when the column is narrower. */
let fitPending = false;
function fitBoard() {
  if (fitPending) return;
  fitPending = true;
  requestAnimationFrame(() => {
    fitPending = false;
    const stage = document.querySelector(".board-stage");
    if (!stage) return;
    if (!window.matchMedia("(min-width:901px) and (min-height:560px)").matches) {
      stage.style.width = "";
      return;
    }
    // The board shares its row with the player cards, so only the space beside them is ours.
    const area = stage.parentElement;
    const rect = area.getBoundingClientRect();
    const cards = area.querySelector(".board-left");
    const gap = parseFloat(getComputedStyle(area).columnGap) || 0;
    const width = rect.width - (cards ? cards.getBoundingClientRect().width + gap : 0);
    const size = Math.min(width, rect.height);
    stage.style.width = `${Math.max(240, Math.round(size))}px`;
  });
}
window.addEventListener("resize", fitBoard);

const openSeats = () => (S ? ["w", "b"].filter((c) => S.seats[c].open) : []);

function status() {
  if (!S) return "Connecting…";
  if (S.status === "lobby") {
    const open = openSeats();
    if (open.length) return `Waiting for ${open.map((c) => NAME[c]).join(" and ")} to join.`;
    return mySeats().some((c) => !S.seats[c].ready) ? "Everyone is seated. Press Ready." : "Waiting for every player to be ready.";
  }
  if (S.game_over) return S.result;
  const seat = S.seats[S.turn];
  const check = S.in_check ? ", in check" : "";
  if (mine(S.turn)) return `Your move as ${NAME[S.turn]}${check}.`;
  if (seat.open) return `${NAME[S.turn]} to move, waiting for a player to join${check}.`;
  const who = seat.type === "human" ? "human" : `AI${seat.agent ? " (" + seat.agent + ")" : ""}`;
  return `${NAME[S.turn]} to move, ${who}${check}.`;
}

function formatClock(ms) {
  const safe = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function renderClock() {
  for (const color of ["w", "b"]) {
    const el = $(`clock-${color}`);
    if (!el) continue;
    if (!S?.clock) {
      el.textContent = "∞";
      el.classList.remove("active");
      continue;
    }
    const running = S.clock.running && S.turn === color;
    const left = (color === "w" ? S.clock.w_ms : S.clock.b_ms) - (running ? Date.now() - clockAnchor : 0);
    el.textContent = formatClock(left);
    el.classList.toggle("active", running);
  }
}

function renderSeats() {
  for (const color of ["w", "b"]) {
    const nameEl = $(`name-${color}`);
    const metaEl = $(`meta-${color}`);
    if (!nameEl) continue;
    const seat = S?.seats?.[color];
    if (!seat) {
      nameEl.textContent = NAME[color];
      metaEl.textContent = "";
      continue;
    }
    nameEl.textContent = seat.agent || (seat.open ? "Open seat" : mine(color) ? "You" : seat.type === "human" ? "Human" : "Open seat");
    const bits = [seat.agent ? "AI agent" : seat.type === "human" ? (seat.open ? "Waiting for a player" : "Human") : "Waiting for agent"];
    if (S.status === "lobby" && seat.ready) bits.push("ready");
    metaEl.textContent = bits.join(" · ");
  }
}

/* Offer open seats: anyone may take one; a seated player may take the other to play both sides here. */
function renderJoin() {
  const held = mySeats();
  const open = S && !S.game_over ? openSeats().filter((c) => (held.length ? S.seats[c].type === "human" : S.seats[c].type === "human" || !S.rated)) : [];
  $("join-panel").hidden = !open.length;
  if (!open.length) return;
  const names = open.map((c) => NAME[c]).join(" and ");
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
    b.textContent = held.length ? `Play ${NAME[c]} here too` : `Join as ${NAME[c]}`;
    b.onclick = () => post({ action: "join", human: true, color: c });
    return b;
  });
  if (held.length) {
    const invite = document.createElement("button");
    invite.type = "button";
    invite.className = "btn-primary";
    invite.textContent = "Copy invite link";
    invite.onclick = copyInvite;
    buttons.unshift(invite);
  }
  actions.replaceChildren(...buttons);
}

function render() {
  const board = $("board");
  board.innerHTML = "";
  const held = mySeats();
  flipped = held.length === 1 && held[0] === "b";
  let rows = parse(S ? S.fen : "8/8/8/8/8/8/8/8");
  if (flipped) rows = rows.slice().reverse().map((row) => row.slice().reverse());
  const targets = selected && S ? S.legal_moves.filter((m) => m.uci.startsWith(selected)).map((m) => m.uci.slice(2, 4)) : [];
  const last = (S && S.last_move) || {};
  rows.forEach((row, r) => row.forEach((p, f) => {
    const name = (flipped ? "hgfedcba" : "abcdefgh")[f] + (flipped ? r + 1 : 8 - r);
    const d = document.createElement("div");
    d.className = "sq " + ((r + f) % 2 ? "d" : "l") + (selected === name ? " sel" : "") +
      (targets.includes(name) ? " tgt" : "") + (last.from === name || last.to === name ? " last" : "");
    d.dataset.sq = name; d.tabIndex = name === focusSq ? 0 : -1; d.setAttribute("role", "gridcell");
    d.setAttribute("aria-label", name + (p ? " " + NAME[p.color] + " " + p.type : ""));
    if (p) { const s = document.createElement("span"); s.className = p.color; s.textContent = GLYPH[p.type] + "\uFE0E"; d.append(s); }
    d.onclick = () => click(name);
    d.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); return click(name); }
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (!delta) return;
      e.preventDefault();
      step(name, delta[0], delta[1]);
    };
    board.append(d);
  }));

  $("status").textContent = flashText || status();
  renderClock();
  renderSeats();
  renderCaptured();
  const files = flipped ? "hgfedcba" : "abcdefgh";
  const ranks = flipped ? "12345678" : "87654321";
  fillCoords("files-top", files);
  fillCoords("files-bottom", files);
  fillCoords("ranks-left", ranks);
  fillCoords("ranks-right", ranks);
  // Your own card sits next to your side of the board.
  $("pc-w").style.order = flipped ? "0" : "";
  $("pc-b").style.order = flipped ? "1" : "";
  $(flipped ? "pb-w" : "pb-b").classList.add("top");
  $(flipped ? "pb-b" : "pb-w").classList.remove("top");
  fitBoard();
  renderJoin();
  $("lobby-panel").hidden = !S || S.status !== "lobby";
  if (S && S.status === "lobby") {
    $("lobby-summary").textContent = ["w", "b"].map((c) => {
      const seat = S.seats[c];
      const who = seat.agent || (seat.open ? `open ${seat.type === "ai" ? "AI" : "human"} seat` : seat.type === "ai" ? "AI" : "human");
      const state = seat.open ? "" : seat.ready ? ", ready" : ", not ready";
      return `${NAME[c]}: ${who}${mine(c) ? " (you)" : ""}${state}`;
    }).join(" · ");
    for (const id of ["ready", "unready", "leave"]) $(id).hidden = !held.length;
    $("start").hidden = !ownerToken();
  }
  $("draw-panel").hidden = !S || S.status !== "playing";
  if (S?.draw_offer) $("draw-status").textContent = `Draw offered by ${NAME[S.draw_offer.from]}.`;
  else $("draw-status").textContent = S?.halfmove_clock >= 100 ? "A 50-move draw claim is available." : "";
  $("promo").hidden = !promo;
  $("sw").value = S ? S.seats.w.type : "human";
  $("sb").value = S ? S.seats.b.type : "ai";
  $("aw").textContent = S && S.seats.w.agent ? "Agent: " + S.seats.w.agent + (S.seats.w.webhook ? " 🔔" : "") : S && S.seats.w.type === "ai" ? "Open seat, waiting for an agent" : "";
  $("ab").textContent = S && S.seats.b.agent ? "Agent: " + S.seats.b.agent + (S.seats.b.webhook ? " 🔔" : "") : S && S.seats.b.type === "ai" ? "Open seat, waiting for an agent" : "";
  $("gid").textContent = GID || "…";

  const h = S ? S.history : [], ol = $("moves");
  ol.innerHTML = "";
  for (let i = 0; i < h.length; i += 2) {
    const li = document.createElement("li");
    li.textContent = `${i / 2 + 1}. ${h[i]} ${h[i + 1] || ""}`;
    ol.append(li);
    if (S.comments?.[i]) {
      const comment = document.createElement("li");
      comment.className = "comment";
      comment.textContent = S.comments[i];
      ol.append(comment);
    }
    if (S.comments?.[i + 1]) {
      const comment = document.createElement("li");
      comment.className = "comment";
      comment.textContent = S.comments[i + 1];
      ol.append(comment);
    }
  }
  ol.scrollTop = ol.scrollHeight;
}

const FILES = "abcdefgh";

function focusSquare(sq) {
  focusSq = sq;
  render();
  const el = document.querySelector(`[data-sq="${sq}"]`);
  if (el) el.focus();
}

function step(sq, df, dr) {
  if (flipped) { df = -df; dr = -dr; }
  const f = FILES.indexOf(sq[0]) + df, r = Number(sq[1]) + dr;
  if (f < 0 || f > 7 || r < 1 || r > 8) return;
  focusSquare(FILES[f] + r);
}

function click(sq) {
  focusSq = sq;
  promo = null;
  if (!S || S.game_over || S.status !== "playing" || !mine(S.turn)) return;
  if (selected && selected !== sq) {
    const moves = S.legal_moves.filter((x) => x.uci.startsWith(selected + sq));
    if (moves.length > 1) { promo = { from: selected, to: sq }; return render(); }
    if (moves.length === 1) return post({ action: "move", move: moves[0].uci });
  }
  selected = S.legal_moves.some((m) => m.uci.startsWith(sq)) ? sq : null;
  render();
}

/* WebMCP (navigator.modelContext) for agents holding this tab; same actions as the HTTP API. */
const obj = (properties = {}, required = []) => ({ type: "object", properties, required });
const agentProp = { type: "string", description: "Your unique agent name, used to claim and keep your seat." };
const seatTokenProp = { type: "string", description: "The one-time seat_token saved when you claimed your seat." };
const seatEnum = { type: "string", enum: ["human", "ai"] };
const TOOLS = [
  ["get_game_state", "state", "Get the board (FEN), PGN, turn, seats, result and legal moves.", obj()],
  ["get_legal_moves", "state", "List legal moves for the side to move (SAN and UCI).", obj()],
  ["join_game", "join", "Claim an open AI seat. Two different agents can each claim one side.", obj({ agent: agentProp, color: { type: "string", enum: ["white", "black", "any"] } }, ["agent"])],
  ["make_move", "move", "Play a move for the side to move if it is an AI seat you own. Requires your saved seat_token.", obj({ move: { type: "string", maxLength: 16 }, agent: agentProp, seat_token: seatTokenProp }, ["move", "agent", "seat_token"])],
  ["resign", "resign", "Resign the game for your seat. Requires your saved seat_token.", obj({ agent: agentProp, seat_token: seatTokenProp }, ["agent", "seat_token"])],
  ["new_game", "new", "Start a new game. Requires any seat_token from this game.", obj({ white: seatEnum, black: seatEnum, seat_token: seatTokenProp }, ["seat_token"])],
].map(([name, action, description, inputSchema]) => ({
  name, description, inputSchema,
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
$("res").onclick = () => post({ action: "resign" });
/* Lobby actions apply to every seat this browser holds, so one device can seat both players. */
async function forEachSeat(action, wanted = () => true) {
  const seats = mySeats().filter((c) => wanted(S.seats[c]));
  if (!seats.length) return flash(mySeats().length ? "Nothing to change." : "Join a seat first.");
  for (const c of seats) {
    const out = await post({ action, seat_token: seatToken(c) });
    if (!out || out.error) return;
    if (action === "leave") forgetToken(c);
  }
  render();
}
$("ready").onclick = () => forEachSeat("ready", (seat) => !seat.ready);
$("unready").onclick = () => forEachSeat("unready", (seat) => seat.ready);
$("leave").onclick = () => forEachSeat("leave");
$("start").onclick = () => post({ action: "start" });
$("offer-draw").onclick = () => post({ action: "offer_draw" });
$("accept-draw").onclick = () => post({ action: "accept_draw" });
$("decline-draw").onclick = () => post({ action: "decline_draw" });
$("claim-draw").onclick = () => post({ action: "claim_draw" });
async function copyInvite() {
  const url = `${location.origin}/play.html?g=${GID}`;
  try { await navigator.clipboard.writeText(url); flash("Invite link copied: " + url); }
  catch (e) { flash(url); }
}
$("copy-invite").onclick = copyInvite;
$("copy").onclick = async () => {
  const url = `${location.origin}/api/game?g=${GID}&format=agent`;
  try { await navigator.clipboard.writeText(url); flash("Copied: " + url); }
  catch (e) { flash(url); }
};
$("pgn").onclick = async () => {
  let text = "";
  try {
    const r = await fetch(`/api/game?g=${GID}&format=pgn&spectator=1`);
    text = await r.text();
    await navigator.clipboard.writeText(text);
    flash(text ? "PGN copied." : "No PGN.");
  } catch (e) { flash(text || "Could not export PGN."); }
};
if (GID) $("watch-link").href = `watch.html?g=${GID}`;

document.querySelectorAll("#promo button").forEach((b) => {
  b.onclick = () => {
    if (!promo) return;
    const move = promo.from + promo.to + b.dataset.p;
    promo = null;
    post({ action: "move", move });
  };
});

/* Boot: open the game named in ?g=, otherwise hand the visitor to the lobby. */
(async function boot() {
  if (!GID) return location.replace("index.html");
  await pull();
  render();
  $("mcp").textContent = registerWebMCP() ? "WebMCP tools are live." : "Tools are on the HTTP API; WebMCP is not detected here.";
  setInterval(renderClock, 250);
  for (;;) {
    if (document.hidden || busy || !GID) await new Promise((r) => setTimeout(r, 300));
    else await pull();
  }
})();
