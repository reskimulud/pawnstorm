/* Chess Table: one game controller shared by the UI (humans) and WebMCP tools (AI agents). */
const NAME = { w: "White", b: "Black" };
const GLYPH = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
const $ = (id) => document.getElementById(id);

let game, seats, resigned, lastMove, selected, events;

function reset(white = "human", black = "ai") {
  game = new Chess();
  seats = { w: { type: white, agent: null }, b: { type: black, agent: null } };
  resigned = null; lastMove = null; selected = null; events = [];
  note("New game started.");
  render();
}

const uci = (m) => m.from + m.to + (m.promotion || "");
const isOver = () => !!resigned || game.game_over();

function result() {
  if (resigned) return `${NAME[resigned]} resigned. ${NAME[resigned === "w" ? "b" : "w"]} wins.`;
  if (game.in_checkmate()) return `Checkmate. ${NAME[game.turn() === "w" ? "b" : "w"]} wins.`;
  if (game.in_stalemate()) return "Draw by stalemate.";
  if (game.in_threefold_repetition()) return "Draw by repetition.";
  if (game.insufficient_material()) return "Draw by insufficient material.";
  if (game.in_draw()) return "Draw.";
  return null;
}

function statusText() {
  const r = result();
  if (r) return r;
  const t = game.turn(), s = seats[t];
  const who = s.type === "human" ? "human" : `AI${s.agent ? " (" + s.agent + ")" : ""}`;
  return `${NAME[t]} to move, ${who}${game.in_check() ? ", in check" : ""}.`;
}

function state() {
  return {
    fen: game.fen(), pgn: game.pgn(), turn: game.turn(), turn_name: NAME[game.turn()],
    in_check: game.in_check(), game_over: isOver(), result: result(),
    history: game.history(), seats,
    legal_moves: isOver() ? [] : game.moves({ verbose: true }).map((m) => ({ san: m.san, uci: uci(m) })),
  };
}

function note(t) { events.unshift(t); events = events.slice(0, 40); }

/* Accepts SAN ("Nf3", "e8=Q") or UCI ("e2e4", "e7e8q"). */
function playMove(input, by) {
  let m = null;
  const u = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(String(input).trim());
  if (u) m = game.move({ from: u[1].toLowerCase(), to: u[2].toLowerCase(), promotion: (u[3] || "q").toLowerCase() });
  else m = game.move(String(input).trim(), { sloppy: true });
  if (!m) return null;
  lastMove = m; selected = null;
  note(`${NAME[m.color]} (${by}): ${m.san}`);
  render();
  return m;
}

/* Shared API. Every tool returns { ok, ... } so agents can self-correct. */
const api = {
  get_game_state: () => ({ ok: true, ...state() }),
  get_legal_moves: () => ({ ok: true, turn: game.turn(), legal_moves: state().legal_moves }),
  join_game({ color = "any", agent } = {}) {
    if (!agent) return { ok: false, error: "Provide a unique 'agent' name, e.g. 'claude' or 'gpt'." };
    const want = { white: "w", w: "w", black: "b", b: "b" }[String(color).toLowerCase()];
    const open = ["w", "b"].filter((c) => (!want || c === want) && seats[c].type === "ai" && (!seats[c].agent || seats[c].agent === agent));
    if (!open.length) return { ok: false, error: "No open AI seat. Seats set to Human cannot be claimed by agents.", seats };
    seats[open[0]].agent = agent;
    note(`${agent} joined as ${NAME[open[0]]}.`);
    render();
    return { ok: true, you_play: open[0], you_are: NAME[open[0]], ...state() };
  },
  make_move({ move, agent = "agent" } = {}) {
    if (isOver()) return { ok: false, error: "Game is over.", result: result() };
    const t = game.turn(), s = seats[t];
    if (s.type === "human") return { ok: false, error: `${NAME[t]} is human-controlled. Wait for the human.` };
    if (s.agent && s.agent !== agent) return { ok: false, error: `${NAME[t]} belongs to agent '${s.agent}'. It is not your turn.` };
    if (!move) return { ok: false, error: "Provide 'move' in SAN (Nf3) or UCI (g1f3)." };
    if (!s.agent) { s.agent = agent; }
    const m = playMove(move, agent);
    if (!m) return { ok: false, error: `Illegal move '${move}'.`, legal_moves: state().legal_moves.map((x) => x.san) };
    return { ok: true, played: m.san, ...state() };
  },
  resign({ agent = "agent" } = {}) {
    if (isOver()) return { ok: false, error: "Game is over." };
    const t = game.turn();
    if (seats[t].type === "human") return { ok: false, error: "Human seat, cannot resign for it." };
    if (seats[t].agent && seats[t].agent !== agent) return { ok: false, error: "Not your seat." };
    resigned = t; note(`${NAME[t]} (${agent}) resigned.`); render();
    return { ok: true, result: result() };
  },
  new_game({ white = "human", black = "ai" } = {}) {
    reset(white === "ai" ? "ai" : "human", black === "human" ? "human" : "ai");
    return { ok: true, ...state() };
  },
};

/* WebMCP registration (navigator.modelContext). */
const obj = (properties = {}, required = []) => ({ type: "object", properties, required });
const agentProp = { type: "string", description: "Your unique agent name, used to claim and keep your seat." };
const seatEnum = { type: "string", enum: ["human", "ai"] };
const TOOLS = [
  ["get_game_state", "Get the board (FEN), PGN, turn, seats, result and legal moves.", obj()],
  ["get_legal_moves", "List legal moves for the side to move (SAN and UCI).", obj()],
  ["join_game", "Claim an open AI seat. Two different agents can each claim one side.", obj({ agent: agentProp, color: { type: "string", enum: ["white", "black", "any"] } }, ["agent"])],
  ["make_move", "Play a move for the side to move if it is an AI seat you own. SAN (Nf3) or UCI (e7e8q).", obj({ move: { type: "string" }, agent: agentProp }, ["move", "agent"])],
  ["resign", "Resign the game for your seat.", obj({ agent: agentProp }, ["agent"])],
  ["new_game", "Start a new game and set each seat to human or ai.", obj({ white: seatEnum, black: seatEnum })],
].map(([name, description, inputSchema]) => ({
  name, description, inputSchema,
  async execute(args) { return { content: [{ type: "text", text: JSON.stringify(api[name](args || {})) }] }; },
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
window.chessAPI = api; // fallback for agents or scripts without WebMCP

/* UI */
function render() {
  const b = $("board"); b.innerHTML = "";
  const targets = selected ? game.moves({ square: selected, verbose: true }).map((m) => m.to) : [];
  game.board().forEach((row, r) => row.forEach((p, f) => {
    const name = "abcdefgh"[f] + (8 - r);
    const d = document.createElement("div");
    d.className = "sq " + ((r + f) % 2 ? "d" : "l") + (selected === name ? " sel" : "") + (targets.includes(name) ? " tgt" : "") +
      (lastMove && (lastMove.from === name || lastMove.to === name) ? " last" : "");
    d.dataset.sq = name; d.tabIndex = 0; d.setAttribute("role", "gridcell");
    d.setAttribute("aria-label", name + (p ? " " + NAME[p.color] + " " + p.type : ""));
    if (p) { const s = document.createElement("span"); s.className = p.color; s.textContent = GLYPH[p.type] + "\uFE0E"; d.append(s); }
    d.onclick = () => click(name);
    d.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); click(name); } };
    b.append(d);
  }));
  $("status").textContent = statusText();
  $("sw").value = seats.w.type; $("sb").value = seats.b.type;
  $("aw").textContent = seats.w.agent ? "Agent: " + seats.w.agent : seats.w.type === "ai" ? "Open seat, waiting for an agent" : "";
  $("ab").textContent = seats.b.agent ? "Agent: " + seats.b.agent : seats.b.type === "ai" ? "Open seat, waiting for an agent" : "";
  const h = game.history(), ol = $("moves"); ol.innerHTML = "";
  for (let i = 0; i < h.length; i += 2) { const li = document.createElement("li"); li.textContent = `${i / 2 + 1}. ${h[i]} ${h[i + 1] || ""}`; ol.append(li); }
  ol.scrollTop = ol.scrollHeight;
  $("log").innerHTML = ""; events.forEach((t) => { const li = document.createElement("li"); li.textContent = t; $("log").append(li); });
}

function click(sq) {
  if (isOver() || seats[game.turn()].type !== "human") return;
  const p = game.get(sq);
  if (selected && selected !== sq) {
    const mv = game.moves({ square: selected, verbose: true }).find((m) => m.to === sq);
    if (mv) return playMove(uci({ from: mv.from, to: mv.to, promotion: mv.promotion ? "q" : "" }), "human");
  }
  selected = p && p.color === game.turn() ? sq : null;
  render();
}

function setSeat(c, type) { seats[c] = { type, agent: null }; render(); }
$("sw").onchange = (e) => setSeat("w", e.target.value);
$("sb").onchange = (e) => setSeat("b", e.target.value);
$("new").onclick = () => reset(seats.w.type, seats.b.type);
$("res").onclick = () => { if (!isOver() && seats[game.turn()].type === "human") { resigned = game.turn(); note(NAME[resigned] + " (human) resigned."); render(); } };

reset();
$("mcp").textContent = registerWebMCP() ? "WebMCP tools are live." : "WebMCP not detected; tools are available at window.chessAPI.";
