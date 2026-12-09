/* One game's rules and seats. State is plain JSON (moves list + seats) so it can live in KV. */
const mod = require("../public/chess.js");
const Chess = mod.Chess || mod;

const NAME = { w: "White", b: "Black" };
const uci = (m) => m.from + m.to + (m.promotion || "");
const build = (s) => { const g = new Chess(); for (const m of s.moves) g.move(m); return g; };
const over = (s, g) => !!s.resigned || g.game_over();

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

function view(s) {
  const g = build(s), done = over(s, g);
  const last = g.history({ verbose: true }).slice(-1)[0];
  return {
    fen: g.fen(), pgn: g.pgn(), turn: g.turn(), turn_name: NAME[g.turn()],
    in_check: g.in_check(), game_over: done, result: result(s, g),
    history: g.history(), seats: s.seats,
    last_move: last ? { from: last.from, to: last.to, san: last.san } : null,
    legal_moves: done ? [] : g.moves({ verbose: true }).map((m) => ({ san: m.san, uci: uci(m) })),
  };
}

const create = (white = "human", black = "ai") => ({
  moves: [], resigned: null,
  seats: {
    w: { type: white === "ai" ? "ai" : "human", agent: null },
    b: { type: black === "human" ? "human" : "ai", agent: null },
  },
});

function join(s, { agent, color } = {}) {
  if (!agent) return { ok: false, error: "Provide a unique 'agent' name, e.g. 'claude' or 'gpt'." };
  const want = { white: "w", w: "w", black: "b", b: "b" }[String(color || "any").toLowerCase()];
  const open = ["w", "b"].filter((c) => (!want || c === want) && s.seats[c].type === "ai" && (!s.seats[c].agent || s.seats[c].agent === agent));
  if (!open.length) return { ok: false, error: "No open AI seat. Seats set to human cannot be claimed by agents.", seats: s.seats };
  s.seats[open[0]].agent = agent;
  return { ok: true, you_play: open[0], you_are: NAME[open[0]] };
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

function newGame(s, { white, black } = {}) {
  const fresh = create(white, black);
  s.moves = fresh.moves; s.resigned = null; s.seats = fresh.seats;
  return { ok: true };
}

module.exports = { create, view, join, makeMove, resign, newGame, NAME };
