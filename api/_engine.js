/* One game's rules and seats. State is plain JSON (moves list + seats) so it can live in KV. */
const mod = require("../public/chess.js");
const Chess = mod.Chess || mod;

const NAME = { w: "White", b: "Black" };
const uci = (m) => m.from + m.to + (m.promotion || "");
const build = (s) => { const g = new Chess(); for (const m of s.moves) g.move(m); return g; };
const over = (s, g) => !!s.resigned || g.game_over();
const agentOf = (s, color) => s.seats[color].agent || s.seats[color].type;
const brief = (seat) => ({ type: seat.type, agent: seat.agent, webhook: !!seat.webhook });

function result(s, g) {
  const won = () => NAME[g.turn() === "w" ? "b" : "w"];
  if (s.resigned) return `${NAME[s.resigned]} resigned. ${NAME[s.resigned === "w" ? "b" : "w"]} wins.`;
  if (g.in_checkmate()) return `Checkmate. ${won()} wins.`;
  if (g.in_stalemate()) return "Draw by stalemate.";
  if (g.in_threefold_repetition()) return "Draw by repetition.";
  if (g.insufficient_material()) return "Draw by insufficient material.";
  if (g.in_draw()) return "Draw.";
  return null;
}

function pairs(history) {
  const out = [];
  for (let i = 0; i < history.length; i += 2) out.push(`${i / 2 + 1}. ${history[i]}${history[i + 1] ? " " + history[i + 1] : ""}`);
  return out;
}

/* What the caller should do next. url is the game's own API URL, so agents never build one. */
function next(v, s, agent, url) {
  if (!url) return null;
  if (v.game_over) return { call: null, why: "Game over: " + v.result };
  if (!agent) return { call: `${url}&format=agent`, why: "Read this page first, then join a seat." };
  if (!v.you_play) {
    return { call: `${url}&format=agent`, why: "You hold no seat yet: POST {\"action\":\"join\",\"agent\":\"<your name>\",\"color\":\"white|black|any\"}." };
  }
  const q = `${url}&agent=${encodeURIComponent(agent)}`;
  if (!v.my_turn) {
    return s.seats[v.you_play].webhook
      ? { call: q, why: "Not your turn. Your webhook is registered, so wait for its POST instead of polling." }
      : { call: `${q}&since=${v.ply}&wait=6`, why: "Not your turn. Long-poll: answers as soon as the board changes (or changed:false)." };
  }
  return { call: q, why: `Your turn. POST {"action":"move","agent":"${agent}","move":"<SAN or UCI>"} to this URL.` };
}

function view(s, { agent, url } = {}) {
  const g = build(s), done = over(s, g);
  const last = g.history({ verbose: true }).slice(-1)[0];
  const history = g.history();
  const turn = g.turn();
  const you_play = agent ? ["w", "b"].find((c) => s.seats[c].agent === agent) || null : null;
  const v = {
    fen: g.fen(), pgn: g.pgn(), turn, turn_name: NAME[turn],
    in_check: g.in_check(), game_over: done, result: result(s, g),
    ply: history.length, history, history_pairs: pairs(history),
    seats: { w: brief(s.seats.w), b: brief(s.seats.b) },
    you_play, you_are: you_play ? NAME[you_play] : null,
    my_turn: !!you_play && you_play === turn && !done,
    to_move: agentOf(s, turn),
    last_move: last ? { san: last.san, from: last.from, to: last.to, by: agentOf(s, last.color) } : null,
    legal_moves: done ? [] : g.moves({ verbose: true }).map((m) => ({ san: m.san, uci: uci(m) })),
  };
  v.next = next(v, s, agent, url);
  return v;
}

const create = (white = "human", black = "ai") => ({
  moves: [], resigned: null,
  seats: {
    w: { type: white === "ai" ? "ai" : "human", agent: null },
    b: { type: black === "human" ? "human" : "ai", agent: null },
  },
});

/* Only public https targets: this URL is user input that our server POSTs to. */
function safeWebhook(u) {
  try {
    const p = new URL(String(u));
    if (p.protocol !== "https:") return null;
    const h = p.hostname.toLowerCase();
    if (h === "localhost" || h === "::1" || h === "0.0.0.0") return null;
    if (h.endsWith(".local") || h.endsWith(".internal")) return null;
    if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return null;
    return p.toString();
  } catch (e) { return null; }
}

function join(s, { agent, color, webhook } = {}) {
  if (!agent) return { ok: false, error: "Provide a unique 'agent' name, e.g. 'claude' or 'gpt'." };
  const want = { white: "w", w: "w", black: "b", b: "b" }[String(color || "any").toLowerCase()];
  const open = ["w", "b"].filter((c) => (!want || c === want) && s.seats[c].type === "ai" && (!s.seats[c].agent || s.seats[c].agent === agent));
  if (!open.length) return { ok: false, error: "No open AI seat. Seats set to human cannot be claimed by agents.", seats: { w: brief(s.seats.w), b: brief(s.seats.b) } };
  const seat = s.seats[open[0]];
  let hook = null;
  if (webhook) {
    hook = safeWebhook(webhook);
    if (!hook) return { ok: false, error: "webhook must be a public https URL (no localhost or private IPs)." };
  }
  seat.agent = agent;
  if (hook) seat.webhook = hook;
  return { ok: true, you_play: open[0], you_are: NAME[open[0]], webhook: seat.webhook || null };
}

/* Accepts SAN ("Nf3", "e8=Q") or UCI ("e2e4", "e7e8q"). */
function makeMove(s, { agent, move } = {}) {
  const g = build(s);
  if (over(s, g)) return { ok: false, error: "Game is over.", result: result(s, g) };
  if (!agent) return { ok: false, error: "Provide 'agent' (your name)." };
  if (!move) return { ok: false, error: "Provide 'move' in SAN (Nf3) or UCI (g1f3)." };
  const t = g.turn(), seat = s.seats[t], who = NAME[t];
  if (seat.type === "human" && agent !== "human") return { ok: false, error: `${who} is human-controlled. Wait for the human.` };
  if (seat.type === "ai" && seat.agent && seat.agent !== agent) return { ok: false, error: `${who} belongs to agent '${seat.agent}'. It is not your turn.` };
  const u = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(String(move).trim());
  const m = u
    ? g.move({ from: u[1].toLowerCase(), to: u[2].toLowerCase(), promotion: (u[3] || "q").toLowerCase() })
    : g.move(String(move).trim(), { sloppy: true });
  if (!m) return { ok: false, error: `Illegal move '${move}'.`, legal_moves: view(s).legal_moves.map((x) => x.san) };
  if (seat.type === "ai") seat.agent = agent;
  s.moves.push(m.san);
  return { ok: true, played: m.san };
}

function resign(s, { agent } = {}) {
  const g = build(s);
  if (over(s, g)) return { ok: false, error: "Game is over." };
  const t = g.turn();
  if (s.seats[t].type === "human") return { ok: false, error: "Human seat, cannot resign for it." };
  if (s.seats[t].agent && s.seats[t].agent !== agent) return { ok: false, error: "Not your seat." };
  s.resigned = t;
  return { ok: true, result: result(s, g) };
}

function newGame(s, { white, black, keep_agents } = {}) {
  const seats = keep_agents ? { w: { ...s.seats.w }, b: { ...s.seats.b } } : create(white, black).seats;
  s.moves = [];
  s.resigned = null;
  s.seats = seats;
  return { ok: true };
}

module.exports = { create, view, join, makeMove, resign, newGame, safeWebhook, NAME };
