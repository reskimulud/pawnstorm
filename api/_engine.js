/* One game's rules and seats. State is plain JSON (moves list + seats) so it can live in KV. */
const crypto = require("crypto");
const dns = require("dns");
const mod = require("../public/chess.js");
const Chess = mod.Chess || mod;

const NAME = { w: "White", b: "Black" };
const uci = (m) => m.from + m.to + (m.promotion || "");
const build = (s) => { const g = new Chess(); for (const m of s.moves) g.move(m); return g; };
const over = (s, g) => !!s.resigned || g.game_over();
const agentOf = (s, color) => s.seats[color].agent || s.seats[color].type;
const brief = (seat) => ({ type: seat.type, agent: seat.agent, webhook: !!seat.webhook });
const hashToken = (token) => crypto.createHash("sha256").update(token).digest();
const validAgent = (agent) => typeof agent === "string" && /^[A-Za-z0-9_.-]{1,32}$/.test(agent) && agent !== "human";
const issueToken = (seat) => {
  const token = crypto.randomBytes(16).toString("hex");
  seat.seat_token_hash = hashToken(token).toString("base64");
  return token;
};
const validSeatToken = (seat, token) => {
  if (!seat || typeof token !== "string" || !seat.seat_token_hash) return false;
  const actual = Buffer.from(seat.seat_token_hash, "base64");
  const expected = hashToken(token);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
};
const issuedTokens = (s) => {
  const tokens = s.__issued_tokens || {};
  delete s.__issued_tokens;
  return tokens;
};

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
    return { call: `${url}&format=agent`, why: "You hold no seat yet: POST {\"action\":\"join\",\"agent\":\"<your name>\",\"color\":\"white|black|any\"}. Save the returned seat_token." };
  }
  const q = `${url}&agent=${encodeURIComponent(agent)}`;
  if (!v.my_turn) {
    return s.seats[v.you_play].webhook
      ? { call: q, why: "Not your turn. Your webhook is registered, so wait for its POST instead of polling." }
      : { call: `${q}&since=${v.rev}&wait=6`, why: "Not your turn. Long-poll: answers as soon as the board changes (or changed:false)." };
  }
  return { call: q, why: `Your turn. POST {"action":"move","agent":"${agent}","seat_token":"<saved token>","move":"<SAN or UCI>"} to this URL.` };
}

function view(s, { agent, url } = {}) {
  const g = build(s), done = over(s, g);
  const last = g.history({ verbose: true }).slice(-1)[0];
  const history = g.history();
  const turn = g.turn();
  const you_play = agent ? ["w", "b"].find((c) => s.seats[c].agent === agent) || null : null;
  const v = {
    rev: s.rev || 0,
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

const create = (white = "human", black = "ai") => {
  const s = {
    rev: 0,
    moves: [], resigned: null,
    seats: {
      w: { type: white === "ai" ? "ai" : "human", agent: null },
      b: { type: black === "human" ? "human" : "ai", agent: null },
    },
  };
  const tokens = {};
  if (s.seats.w.type === "human") tokens.w = issueToken(s.seats.w);
  if (s.seats.b.type === "human") tokens.b = issueToken(s.seats.b);
  Object.defineProperty(s, "__issued_tokens", { value: tokens, enumerable: false, configurable: true });
  return s;
};

function privateIPv4(address) {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = octets;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

function privateIPv6(address) {
  const normalized = address.toLowerCase();
  if (normalized.startsWith("::ffff:")) {
    const ipv4 = normalized.slice(7);
    return ipv4.includes(".") ? privateIPv4(ipv4) : true;
  }
  return normalized === "::" || normalized === "::1" ||
    normalized.startsWith("fc") || normalized.startsWith("fd") ||
    /^fe[89ab]/.test(normalized);
}

function privateAddress(address, family) {
  return family === 6 ? privateIPv6(address) : privateIPv4(address);
}

/* Only public https targets: this URL is user input that our server POSTs to. */
async function safeWebhook(u, lookup = dns.promises.lookup) {
  try {
    const p = new URL(String(u));
    if (p.protocol !== "https:") return null;
    if (p.username || p.password) return null;
    const h = p.hostname.toLowerCase();
    if (h.startsWith("[") || h.endsWith("]")) return null;
    if (h === "localhost") return null;
    if (h.endsWith(".local") || h.endsWith(".internal")) return null;
    const addresses = await lookup(h, { all: true, verbatim: true });
    if (!Array.isArray(addresses) || !addresses.length || addresses.some((a) => privateAddress(a.address, a.family))) return null;
    return p.toString();
  } catch (e) {
    return null;
  }
}

async function join(s, { agent, color, webhook, lookup } = {}) {
  if (!validAgent(agent)) return { ok: false, error: "Invalid agent name. Use 1-32 letters, digits, '_', '.', or '-', and not 'human'." };
  if (["w", "b"].some((c) => s.seats[c].agent === agent)) return { ok: false, error: "Agent already owns a seat." };
  const want = { white: "w", w: "w", black: "b", b: "b" }[String(color || "any").toLowerCase()];
  const open = ["w", "b"].filter((c) => (!want || c === want) && s.seats[c].type === "ai" && (!s.seats[c].agent || s.seats[c].agent === agent));
  if (!open.length) return { ok: false, error: "No open AI seat. Seats set to human cannot be claimed by agents.", seats: { w: brief(s.seats.w), b: brief(s.seats.b) } };
  const seat = s.seats[open[0]];
  let hook = null;
  if (webhook) {
    hook = await safeWebhook(webhook, lookup);
    if (!hook) return { ok: false, error: "webhook must be a public https URL (no localhost or private IPs)." };
  }
  const seatToken = issueToken(seat);
  const webhookSecret = crypto.randomBytes(32).toString("hex");
  seat.agent = agent;
  if (hook) seat.webhook = hook;
  seat.webhook_secret = webhookSecret;
  s.rev = (s.rev || 0) + 1;
  return {
    ok: true,
    you_play: open[0],
    you_are: NAME[open[0]],
    webhook: seat.webhook || null,
    seat_token: seatToken,
    webhook_secret: webhookSecret,
  };
}

/* Accepts SAN ("Nf3", "e8=Q") or UCI ("e2e4", "e7e8q"). */
function makeMove(s, { agent, seat_token, move } = {}) {
  const g = build(s);
  if (over(s, g)) return { ok: false, error: "Game is over.", result: result(s, g) };
  if (typeof move !== "string" || move.length > 16 || !move.trim()) return { ok: false, error: "Provide 'move' (max 16 characters) in SAN (Nf3) or UCI (g1f3)." };
  const t = g.turn(), seat = s.seats[t], who = NAME[t];
  if (agent !== undefined && !validAgent(agent)) return { ok: false, error: "Invalid agent name. Use 1-32 letters, digits, '_', '.', or '-', and not 'human'." };
  if (seat.type === "ai" && (!agent || seat.agent !== agent)) return { ok: false, error: `${who} belongs to agent '${seat.agent || "no one"}'. Provide the owning agent name.` };
  if (!validSeatToken(seat, seat_token)) return { ok: false, error: "Invalid or missing seat_token for this seat." };
  const u = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(String(move).trim());
  const m = u
    ? g.move({ from: u[1].toLowerCase(), to: u[2].toLowerCase(), promotion: (u[3] || "q").toLowerCase() })
    : g.move(String(move).trim(), { sloppy: true });
  if (!m) return { ok: false, error: `Illegal move '${move}'.`, legal_moves: view(s).legal_moves.map((x) => x.san) };
  s.moves.push(m.san);
  s.rev = (s.rev || 0) + 1;
  return { ok: true, played: m.san };
}

function resign(s, { agent, seat_token } = {}) {
  const g = build(s);
  if (over(s, g)) return { ok: false, error: "Game is over." };
  const t = g.turn();
  const seat = s.seats[t];
  if (agent !== undefined && !validAgent(agent)) return { ok: false, error: "Invalid agent name. Use 1-32 letters, digits, '_', '.', or '-', and not 'human'." };
  if (seat.type === "ai" && (!agent || seat.agent !== agent)) return { ok: false, error: "Not your seat." };
  if (!validSeatToken(seat, seat_token)) return { ok: false, error: "Invalid or missing seat_token for this seat." };
  s.resigned = t;
  s.rev = (s.rev || 0) + 1;
  return { ok: true, result: result(s, g) };
}

function newGame(s, { white, black, keep_agents, seat_token } = {}) {
  if (!["w", "b"].some((c) => validSeatToken(s.seats[c], seat_token))) return { ok: false, error: "Invalid or missing seat_token for a seat in this game." };
  const fresh = keep_agents ? null : create(white, black);
  const seats = keep_agents ? { w: { ...s.seats.w }, b: { ...s.seats.b } } : fresh.seats;
  const tokens = fresh ? issuedTokens(fresh) : {};
  s.moves = [];
  s.resigned = null;
  s.seats = seats;
  s.rev = (s.rev || 0) + 1;
  return { ok: true, seat_tokens: tokens };
}

module.exports = { create, view, join, makeMove, resign, newGame, safeWebhook, validAgent, issuedTokens, NAME };
