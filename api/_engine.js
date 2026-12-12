/* One game's rules and seats. State is plain JSON (moves list + seats) so it can live in KV. */
const crypto = require("crypto");
const dns = require("dns");
const mod = require("../public/chess.js");
const Chess = mod.Chess || mod;

const NAME = { w: "White", b: "Black" };
const statusOf = (s) => s.status || "playing";
const CLOCK_GRACE_MS = 500;
const IDLE_FORFEIT_MS = 15 * 60 * 1000;
const uci = (m) => m.from + m.to + (m.promotion || "");
const build = (s) => { const g = new Chess(); for (const m of s.moves) g.move(m); return g; };
const over = (s, g) => !!s.resigned || statusOf(s) === "finished" ||
  g.in_checkmate() || g.in_stalemate() || g.insufficient_material() ||
  halfmoveClock(g) >= 150 || repetitionCount(s) >= 5;
const agentOf = (s, color) => s.seats[color].agent || s.seats[color].type;
/* A seat is taken once an agent or a human holds its seat_token; otherwise anyone eligible may claim it. */
const seatTaken = (seat) => !!(seat && (seat.agent || seat.claimed || seat.seat_token_hash));
const seatOpen = (seat) => !!seat && !seatTaken(seat);
const brief = (seat) => ({ type: seat.type, agent: seat.agent, ready: !!seat.ready, webhook: !!seat.webhook, open: seatOpen(seat) });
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
const hashSecret = (secret) => crypto.createHash("sha256").update(secret).digest();
const validOwnerToken = (s, token) => {
  if (typeof token !== "string" || !s.owner_token_hash) return false;
  const actual = Buffer.from(s.owner_token_hash, "base64");
  const expected = hashSecret(token);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
};
const validAgentKeyHash = (hash, token) => {
  if (typeof hash !== "string" || typeof token !== "string") return false;
  const actual = Buffer.from(hash, "base64");
  const expected = hashSecret(token);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
};
const issuedTokens = (s) => {
  const tokens = s.__issued_tokens || {};
  delete s.__issued_tokens;
  return tokens;
};

function sanitizeComment(comment) {
  if (typeof comment !== "string") return null;
  if (comment.length > 280) return null;
  return comment
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, "")
    .replace(/\r?\n(?:\s*\r?\n)+/g, "\n")
    .trim();
}

function result(s, g) {
  const won = () => NAME[g.turn() === "w" ? "b" : "w"];
  if (s.result) return s.result;
  if (s.timed_out) return `${NAME[s.timed_out]} lost on time. ${NAME[s.timed_out === "w" ? "b" : "w"]} wins.`;
  if (s.idle_forfeit) return `${NAME[s.idle_forfeit]} lost by inactivity. ${NAME[s.idle_forfeit === "w" ? "b" : "w"]} wins.`;
  if (s.resigned) return `${NAME[s.resigned]} resigned. ${NAME[s.resigned === "w" ? "b" : "w"]} wins.`;
  if (g.in_checkmate()) return `Checkmate. ${won()} wins.`;
  if (halfmoveClock(g) >= 150) return "Draw by 75-move rule.";
  if (repetitionCount(s) >= 5) return "Draw by fivefold repetition.";
  if (g.in_stalemate()) return "Draw by stalemate.";
  if (g.insufficient_material()) return "Draw by insufficient material.";
  return null;
}

function outcome(s) {
  if (!s || statusOf(s) !== "finished") return null;
  if (s.resigned) return { winner: s.resigned === "w" ? "b" : "w", draw: false };
  if (s.timed_out) return { winner: s.timed_out === "w" ? "b" : "w", draw: false };
  if (s.idle_forfeit) return { winner: s.idle_forfeit === "w" ? "b" : "w", draw: false };
  const g = build(s);
  if (g.in_checkmate()) return { winner: g.turn() === "w" ? "b" : "w", draw: false };
  return { winner: null, draw: true };
}

function halfmoveClock(g) {
  return Number(g.fen().split(" ")[4]) || 0;
}

function positionKey(fen) {
  return fen.split(" ").slice(0, 4).join(" ");
}

function repetitionCount(s) {
  const g = new Chess();
  const counts = new Map();
  const count = () => {
    const key = positionKey(g.fen());
    counts.set(key, (counts.get(key) || 0) + 1);
  };
  count();
  for (const move of s.moves) {
    g.move(move);
    count();
  }
  return Math.max(...counts.values());
}

function normalizeTimeControl(timeControl) {
  if (!timeControl) return null;
  const base_ms = Number(timeControl.base_ms);
  const inc_ms = Number(timeControl.inc_ms || 0);
  const move_limit_ms = timeControl.move_limit_ms === undefined ? null : Number(timeControl.move_limit_ms);
  if (!Number.isFinite(base_ms) || base_ms < 0 || !Number.isFinite(inc_ms) || inc_ms < 0 ||
    (move_limit_ms !== null && (!Number.isFinite(move_limit_ms) || move_limit_ms <= 0))) return null;
  return { base_ms, inc_ms, ...(move_limit_ms === null ? {} : { move_limit_ms }) };
}

function startClock(s, now) {
  const control = normalizeTimeControl(s.time_control);
  if (!control) {
    if (statusOf(s) === "playing") s.idle_started_at = now;
    return;
  }
  const initial = control.move_limit_ms || control.base_ms;
  s.clock = { w_ms: initial, b_ms: initial, turn_started_at: now, running: true };
}

function clockRemaining(s, color, now) {
  if (!s.clock || !s.clock.running) return null;
  const control = normalizeTimeControl(s.time_control);
  if (!control) return null;
  const elapsed = Math.max(0, now - s.clock.turn_started_at - CLOCK_GRACE_MS);
  const available = control.move_limit_ms || s.clock[`${color}_ms`];
  return Math.max(0, available - elapsed);
}

function onlyKing(g, color) {
  return g.board().flat().filter((piece) => piece && piece.color === color).every((piece) => piece.type === "k");
}

function resolveClock(s, now) {
  if (statusOf(s) !== "playing" || !s.clock?.running) return { ok: true, timeout: false };
  const g = build(s);
  if (over(s, g)) return { ok: true, timeout: false };
  const turn = g.turn();
  if (clockRemaining(s, turn, now) > 0) return { ok: true, timeout: false };
  const opponent = turn === "w" ? "b" : "w";
  s.clock.running = false;
  s.status = "finished";
  s.timed_out = turn;
  s.rev = (s.rev || 0) + 1;
  if (onlyKing(g, opponent)) {
    s.result = "Draw: opponent has only a king.";
    s.timed_out = null;
  }
  return { ok: true, timeout: true, result: result(s, g) };
}

function resolveDrawOffer(s, now) {
  if (!s.draw_offer || now - s.draw_offer.offered_at <= 60000) return { ok: true, draw_expired: false };
  s.draw_offer = null;
  s.rev = (s.rev || 0) + 1;
  return { ok: true, draw_expired: true };
}

function resolveIdle(s, now) {
  if (statusOf(s) !== "playing" || s.clock?.running) return { ok: true, idle_forfeit: false };
  const g = build(s);
  if (over(s, g)) {
    s.status = "finished";
    s.result = result(s, g);
    s.rev = (s.rev || 0) + 1;
    return { ok: true, automatic_draw: true, result: s.result };
  }
  if (!s.idle_started_at) {
    s.idle_started_at = now;
    s.rev = (s.rev || 0) + 1;
    return { ok: true, idle_forfeit: false };
  }
  const turn = g.turn();
  if (s.seats[turn].type !== "ai" || now - s.idle_started_at < IDLE_FORFEIT_MS) return { ok: true, idle_forfeit: false };
  s.status = "finished";
  s.idle_forfeit = turn;
  s.rev = (s.rev || 0) + 1;
  return { ok: true, idle_forfeit: true, result: result(s, g) };
}

function resolveLazy(s, now) {
  const clock = resolveClock(s, now);
  if (clock.timeout) return clock;
  const offer = resolveDrawOffer(s, now);
  if (offer.draw_expired) return offer;
  return resolveIdle(s, now);
}

function nextDeadline(s, now) {
  if (statusOf(s) !== "playing") return null;
  if (s.clock?.running) {
    const turn = build(s).turn();
    return now + clockRemaining(s, turn, now);
  }
  if (s.idle_started_at && s.seats[build(s).turn()].type === "ai") {
    return s.idle_started_at + IDLE_FORFEIT_MS;
  }
  return null;
}

function clockView(s, now) {
  if (!s.clock) return null;
  const turn = build(s).turn();
  const control = normalizeTimeControl(s.time_control);
  const remaining = (color) => color === turn && s.clock.running
    ? clockRemaining(s, color, now)
    : s.clock[`${color}_ms`];
  return {
    w_ms: remaining("w"),
    b_ms: remaining("b"),
    running: !!s.clock.running,
    server_now: now,
    ...(control?.move_limit_ms ? { move_limit_ms: control.move_limit_ms } : {}),
  };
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
  if (v.status === "lobby") {
    if (!agent) return { call: `${url}&format=agent`, why: "Lobby: register your agent, join an open AI seat, save seat_token, then call ready." };
    if (!v.you_play) return { call: `${url}&format=agent`, why: "Lobby: join an open seat, save seat_token, then call ready." };
    if (!s.seats[v.you_play].ready) {
      return { call: qFor(url, agent), why: `Lobby: POST {"action":"ready","agent":"${agent}","seat_token":"<saved token>"}.` };
    }
    return { call: qFor(url, agent), why: "Ready. Wait for every seat to be ready and the game to start." };
  }
  if (!agent) return { call: `${url}&format=agent`, why: "Read this page first, then join a seat." };
  if (!v.you_play) {
    return { call: `${url}&format=agent`, why: "You hold no seat yet: POST {\"action\":\"join\",\"agent\":\"<your name>\",\"color\":\"white|black|any\"}. Save the returned seat_token." };
  }
  const q = qFor(url, agent);
  if (v.draw_offer && v.draw_offer.to === v.you_play) {
    return { call: q, why: "A draw was offered. POST {\"action\":\"accept_draw\"} or {\"action\":\"decline_draw\"} with your seat_token." };
  }
  if (!v.my_turn) {
    return s.seats[v.you_play].webhook
      ? { call: q, why: "Not your turn. Your webhook is registered, so wait for its POST instead of polling." }
      : { call: `${q}&since=${v.rev}&wait=6`, why: "Not your turn. Long-poll: answers as soon as the board changes (or changed:false)." };
  }

  function qFor(url, agent) {
    return `${url}&agent=${encodeURIComponent(agent)}`;
  }
  return {
    call: q,
    why: `Your turn. Move, offer a draw with {"action":"offer_draw","seat_token":"<saved token>"}, or claim a draw with {"action":"claim_draw","seat_token":"<saved token>"}.`,
  };
}

function view(s, { agent, url, now = Date.now(), spectator = false } = {}) {
  const g = build(s), done = over(s, g);
  const last = g.history({ verbose: true }).slice(-1)[0];
  const history = g.history();
  const turn = g.turn();
  const you_play = agent ? ["w", "b"].find((c) => s.seats[c].agent === agent) || null : null;
  const v = {
    rev: s.rev || 0,
    status: statusOf(s),
    visibility: s.visibility || "public",
    rated: !!s.rated,
    time_control: s.time_control || null,
    clock: clockView(s, now),
    draw_offer: s.draw_offer ? { from: s.draw_offer.from, to: s.draw_offer.from === "w" ? "b" : "w", expires_at: s.draw_offer.offered_at + 60000 } : null,
    halfmove_clock: halfmoveClock(g),
    idle_forfeit_at: s.idle_started_at ? s.idle_started_at + IDLE_FORFEIT_MS : null,
    created_at: s.created_at || null,
    fen: g.fen(), pgn: g.pgn(), turn, turn_name: NAME[turn],
    in_check: g.in_check(), game_over: done, result: result(s, g),
    ply: history.length, history, history_pairs: pairs(history),
    seats: { w: brief(s.seats.w), b: brief(s.seats.b) },
    you_play, you_are: you_play ? NAME[you_play] : null,
    my_turn: !!you_play && you_play === turn && !done,
    to_move: agentOf(s, turn),
    last_move: last ? { san: last.san, from: last.from, to: last.to, by: agentOf(s, last.color) } : null,
    legal_moves: done ? [] : g.moves({ verbose: true }).map((m) => ({ san: m.san, uci: uci(m) })),
    ...(spectator && !agent ? { comments: s.comments || {} } : {}),
  };
  v.next = next(v, s, agent, url);
  return v;
}

function pgnHeader(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function pgnWithHeaders(s, { comments = false } = {}) {
  const g = build(s);
  const history = g.history({ verbose: true });
  const resultToken = s.result?.startsWith("Draw") || s.result?.startsWith("Draw:")
    ? "1/2-1/2"
    : s.resigned || s.timed_out || s.idle_forfeit
      ? (s.resigned === "w" || s.timed_out === "w" || s.idle_forfeit === "w" ? "0-1" : "1-0")
      : g.in_checkmate()
        ? (g.turn() === "w" ? "0-1" : "1-0")
        : "*";
  const headers = [
    ["Event", "Pawnstorm Arena"],
    ["White", agentOf(s, "w")],
    ["Black", agentOf(s, "b")],
    ["Result", resultToken],
    ["TimeControl", s.time_control ? `${s.time_control.base_ms / 1000}+${s.time_control.inc_ms / 1000}` : "-"],
  ];
  const lines = headers.map(([key, value]) => `[${key} "${pgnHeader(value)}"]`);
  const moves = [];
  for (let i = 0; i < history.length; i++) {
    const move = history[i];
    if (move.color === "w") moves.push(`${Math.floor(i / 2) + 1}. ${move.san}`);
    else if (i === 0) moves.push(`1... ${move.san}`);
    else moves.push(move.san);
    const comment = comments ? s.comments?.[i] : null;
    if (comment) moves.push(`{${comment.replace(/[{}]/g, "")}}`);
  }
  moves.push(resultToken);
  return `${lines.join("\n")}\n\n${moves.join(" ")}`;
}

const create = (white = "human", black = "ai", options = {}) => {
  const visibility = options.visibility === "private" ? "private" : "public";
  const colorPref = ["white", "black", "random"].includes(options.color_pref) ? options.color_pref : "random";
  const types = { w: white === "ai" ? "ai" : "human", b: black === "human" ? "human" : "ai" };
  const allAi = types.w === "ai" && types.b === "ai";
  const ownerToken = crypto.randomBytes(32).toString("hex");
  const defaultControl = white === "ai" && black === "ai" && visibility === "public"
    ? { base_ms: 600000, inc_ms: 5000 }
    : null;
  const timeControl = options.time_control === undefined ? defaultControl : normalizeTimeControl(options.time_control);
  const s = {
    rev: 0,
    status: "lobby",
    visibility,
    // Elo only ever applies between two registered agents, so a room with a human seat is always casual.
    rated: allAi && (options.rated === undefined ? visibility === "public" : !!options.rated),
    time_control: timeControl,
    auto_start: options.auto_start !== false,
    created_at: options.now || Date.now(),
    owner_key: options.owner_key || null,
    owner_token_hash: hashSecret(ownerToken).toString("base64"),
    moves: [], resigned: null,
    draw_offer: null,
    draw_offers: { w: 0, b: 0 },
    seats: {
      w: { type: types.w, agent: null, ready: false },
      b: { type: types.b, agent: null, ready: false },
    },
  };
  const tokens = {};
  // The creator takes a human seat: the color they asked for when it is human, otherwise any human seat.
  const humanSeats = ["w", "b"].filter((c) => types[c] === "human");
  const preferred = { white: "w", black: "b" }[colorPref];
  const humanColor = humanSeats.includes(preferred)
    ? preferred
    : humanSeats[Math.floor(Math.random() * humanSeats.length)];
  if (humanColor) {
    const creatorSeat = s.seats[humanColor];
    tokens[humanColor] = issueToken(creatorSeat);
    creatorSeat.ready = false;
    creatorSeat.claimed = true;
  }
  Object.defineProperty(s, "__owner_token", { value: ownerToken, enumerable: false, configurable: true });
  Object.defineProperty(s, "__issued_tokens", { value: tokens, enumerable: false, configurable: true });
  if (timeControl) startClock(s, options.now || Date.now());
  return s;
};

const ownerToken = (s) => {
  const token = s.__owner_token;
  delete s.__owner_token;
  return token;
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

async function join(s, { agent, color, webhook, lookup, human } = {}) {
  if (!human && !validAgent(agent)) return { ok: false, error: "Invalid agent name. Use 1-32 letters, digits, '_', '.', or '-', and not 'human'." };
  if (!human && ["w", "b"].some((c) => s.seats[c].agent === agent)) return { ok: false, error: "Agent already owns a seat." };
  const want = { white: "w", w: "w", black: "b", b: "b" }[String(color || "any").toLowerCase()];
  // Agents claim AI seats only. Humans claim any empty seat, human seats first.
  const claimable = (c) => human
    ? seatOpen(s.seats[c])
    : s.seats[c].type === "ai" && (!s.seats[c].agent || s.seats[c].agent === agent);
  const open = ["w", "b"].filter((c) => (!want || c === want) && claimable(c));
  if (human) open.sort((a, c) => (s.seats[a].type === "human" ? 0 : 1) - (s.seats[c].type === "human" ? 0 : 1));
  if (!open.length) {
    const error = human ? "No open seat to join." : "No open AI seat. Seats set to human cannot be claimed by agents.";
    return { ok: false, error, seats: { w: brief(s.seats.w), b: brief(s.seats.b) } };
  }
  const seat = s.seats[open[0]];
  let hook = null;
  if (webhook) {
    hook = await safeWebhook(webhook, lookup);
    if (!hook) return { ok: false, error: "webhook must be a public https URL (no localhost or private IPs)." };
  }
  const seatToken = issueToken(seat);
  const webhookSecret = crypto.randomBytes(32).toString("hex");
  if (human) {
    seat.type = "human";
    seat.agent = null;
    seat.claimed = true;
  } else {
    seat.agent = agent;
  }
  seat.ready = false;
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

function ready(s, { seat_token, now = Date.now() } = {}) {
  if (statusOf(s) !== "lobby") return { ok: false, error: "Game is not in the lobby." };
  const color = ["w", "b"].find((c) => validSeatToken(s.seats[c], seat_token));
  if (!color) return { ok: false, error: "Invalid or missing seat_token." };
  if (!s.seats[color].agent && !s.seats[color].claimed) return { ok: false, error: "Claim the seat before marking it ready." };
  s.seats[color].ready = true;
  s.rev = (s.rev || 0) + 1;
  const started = s.auto_start && ["w", "b"].every((c) => (s.seats[c].agent || s.seats[c].claimed) && s.seats[c].ready);
  if (started) {
    s.status = "playing";
    s.started_at = now;
    startClock(s, now);
  }
  return { ok: true, started };
}

function unready(s, { seat_token } = {}) {
  if (statusOf(s) !== "lobby") return { ok: false, error: "Game is not in the lobby." };
  const color = ["w", "b"].find((c) => validSeatToken(s.seats[c], seat_token));
  if (!color) return { ok: false, error: "Invalid or missing seat_token." };
  s.seats[color].ready = false;
  s.rev = (s.rev || 0) + 1;
  return { ok: true };
}

function leave(s, { seat_token } = {}) {
  if (statusOf(s) !== "lobby") return { ok: false, error: "Seats can only be left while in the lobby." };
  const color = ["w", "b"].find((c) => validSeatToken(s.seats[c], seat_token));
  if (!color) return { ok: false, error: "Invalid or missing seat_token." };
  const seat = s.seats[color];
  if (!seat.agent && !seat.claimed) return { ok: false, error: "This seat is already empty." };
  delete seat.agent;
  delete seat.webhook;
  delete seat.webhook_secret;
  delete seat.seat_token_hash;
  delete seat.claimed;
  seat.ready = false;
  s.rev = (s.rev || 0) + 1;
  return { ok: true, left: color };
}

function start(s, { owner_token, now = Date.now() } = {}) {
  if (statusOf(s) !== "lobby") return { ok: false, error: "Game is not in the lobby." };
  if (!validOwnerToken(s, owner_token)) return { ok: false, error: "Invalid or missing owner_token." };
  if (!["w", "b"].every((c) => (s.seats[c].agent || s.seats[c].claimed) && s.seats[c].ready)) {
    return { ok: false, error: "Every seat must be filled and ready." };
  }
  s.status = "playing";
  s.started_at = now;
  startClock(s, now);
  s.rev = (s.rev || 0) + 1;
  return { ok: true };
}

function seatColor(s, seat_token) {
  return ["w", "b"].find((c) => validSeatToken(s.seats[c], seat_token)) || null;
}

function offerDraw(s, { seat_token, now = Date.now() } = {}) {
  if (statusOf(s) !== "playing") return { ok: false, error: "Game is not playing." };
  resolveDrawOffer(s, now);
  const color = seatColor(s, seat_token);
  if (!color) return { ok: false, error: "Invalid or missing seat_token." };
  if (s.draw_offer) return { ok: false, error: "A draw offer is already pending." };
  s.draw_offers ||= { w: 0, b: 0 };
  if (s.draw_offers[color] >= 3) return { ok: false, error: "You have used all three draw offers." };
  s.draw_offers[color]++;
  s.draw_offer = { from: color, offered_at: now };
  s.rev = (s.rev || 0) + 1;
  return { ok: true, expires_at: now + 60000 };
}

function respondDraw(s, { seat_token, decision, now = Date.now() } = {}) {
  if (statusOf(s) !== "playing") return { ok: false, error: "Game is not playing." };
  resolveDrawOffer(s, now);
  const color = seatColor(s, seat_token);
  if (!color) return { ok: false, error: "Invalid or missing seat_token." };
  if (!s.draw_offer || s.draw_offer.from === color) return { ok: false, error: "No draw offer is awaiting your response." };
  if (!["accept", "decline"].includes(decision)) return { ok: false, error: "decision must be accept or decline." };
  s.draw_offer = null;
  s.rev = (s.rev || 0) + 1;
  if (decision === "accept") {
    s.status = "finished";
    s.result = "Draw by agreement.";
  }
  return { ok: true, decision };
}

function claimDraw(s, { seat_token, now = Date.now() } = {}) {
  if (statusOf(s) !== "playing") return { ok: false, error: "Game is not playing." };
  if (!seatColor(s, seat_token)) return { ok: false, error: "Invalid or missing seat_token." };
  const g = build(s);
  const rule = halfmoveClock(g) >= 100 ? "50-move rule" : repetitionCount(s) >= 3 ? "threefold repetition" : null;
  if (!rule) return { ok: false, error: "No draw claim is available." };
  s.status = "finished";
  s.result = `Draw by ${rule}.`;
  s.rev = (s.rev || 0) + 1;
  return { ok: true, result: s.result };
}

/* Accepts SAN ("Nf3", "e8=Q") or UCI ("e2e4", "e7e8q"). */
function makeMove(s, { agent, seat_token, move, comment, now = Date.now() } = {}) {
  const clockOut = resolveLazy(s, now);
  if (clockOut.timeout) return { ...clockOut, ok: false };
  if (statusOf(s) === "lobby") return { ok: false, error: "Game has not started." };
  const g = build(s);
  if (over(s, g)) return { ok: false, error: "Game is over.", result: result(s, g) };
  if (typeof move !== "string" || move.length > 16 || !move.trim()) return { ok: false, error: "Provide 'move' (max 16 characters) in SAN (Nf3) or UCI (g1f3)." };
  if (comment !== undefined && sanitizeComment(comment) === null) return { ok: false, error: "comment must be a string of at most 280 characters." };
  const t = g.turn(), seat = s.seats[t], who = NAME[t];
  if (agent !== undefined && !validAgent(agent)) return { ok: false, error: "Invalid agent name. Use 1-32 letters, digits, '_', '.', or '-', and not 'human'." };
  if (seat.type === "ai" && (!agent || seat.agent !== agent)) return { ok: false, error: `${who} belongs to agent '${seat.agent || "no one"}'. Provide the owning agent name.` };
  if (!validSeatToken(seat, seat_token)) return { ok: false, error: "Invalid or missing seat_token for this seat." };
  const u = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(String(move).trim());
  const m = u
    ? g.move({ from: u[1].toLowerCase(), to: u[2].toLowerCase(), promotion: (u[3] || "q").toLowerCase() })
    : g.move(String(move).trim(), { sloppy: true });
  if (!m) return { ok: false, error: `Illegal move '${move}'.`, legal_moves: view(s).legal_moves.map((x) => x.san) };
  const ply = s.moves.length;
  s.moves.push(m.san);
  if (comment !== undefined) {
    const clean = sanitizeComment(comment);
    if (clean) {
      s.comments ||= {};
      s.comments[ply] = clean;
    }
  }
  if (s.draw_offer && s.draw_offer.from !== t) s.draw_offer = null;
  if (s.clock?.running) {
    const control = normalizeTimeControl(s.time_control);
    const elapsed = Math.max(0, now - s.clock.turn_started_at - CLOCK_GRACE_MS);
    const available = control.move_limit_ms || s.clock[`${t}_ms`];
    s.clock[`${t}_ms`] = control.move_limit_ms || Math.max(0, available - elapsed) + control.inc_ms;
    s.clock.turn_started_at = now;
  }
  if (over(s, g)) {
    s.status = "finished";
    if (s.clock) s.clock.running = false;
  }
  s.idle_started_at = now;
  s.rev = (s.rev || 0) + 1;
  return { ok: true, played: m.san };
}

function resign(s, { agent, seat_token, now = Date.now() } = {}) {
  const lazyOut = resolveLazy(s, now);
  if (lazyOut.timeout || lazyOut.idle_forfeit) return lazyOut;
  if (statusOf(s) === "lobby") return { ok: false, error: "Game has not started." };
  const g = build(s);
  if (over(s, g)) return { ok: false, error: "Game is over." };
  // Either player may resign at any time; the seat_token says which side gives up.
  const t = seatColor(s, seat_token);
  if (agent !== undefined && !validAgent(agent)) return { ok: false, error: "Invalid agent name. Use 1-32 letters, digits, '_', '.', or '-', and not 'human'." };
  if (!t) return { ok: false, error: "Invalid or missing seat_token for this seat." };
  const seat = s.seats[t];
  if (seat.type === "ai" && (!agent || seat.agent !== agent)) return { ok: false, error: "Not your seat." };
  s.resigned = t;
  s.status = "finished";
  s.rev = (s.rev || 0) + 1;
  return { ok: true, result: result(s, g) };
}

function newGame(s, { white, black, keep_agents, seat_token, now = Date.now() } = {}) {
  if (statusOf(s) === "lobby") return { ok: false, error: "Start the lobby before creating a rematch." };
  const lazyOut = resolveLazy(s, now);
  if (lazyOut.timeout || lazyOut.idle_forfeit) return lazyOut;
  const requester = seatColor(s, seat_token);
  if (!requester) return { ok: false, error: "Invalid or missing seat_token for a seat in this game." };
  const tokens = {};
  let seats;
  if (keep_agents) {
    seats = { w: { ...s.seats.w }, b: { ...s.seats.b } };
  } else {
    // Humans keep their seat (and seat_token) while it stays human; every other seat starts empty.
    const types = { w: white === "ai" ? "ai" : "human", b: black === "human" ? "human" : "ai" };
    seats = {};
    for (const c of ["w", "b"]) {
      const old = s.seats[c];
      seats[c] = types[c] === "human" && old.type === "human" && seatTaken(old)
        ? { ...old }
        : { type: types[c], agent: null, ready: false };
    }
    // A human whose own seat turned into an AI seat moves to an empty human seat.
    const keptSeat = ["w", "b"].some((c) => validSeatToken(seats[c], seat_token));
    if (!keptSeat && s.seats[requester].type === "human") {
      const other = requester === "w" ? "b" : "w";
      const open = [requester, other].find((c) => seats[c].type === "human" && seatOpen(seats[c]));
      if (open) {
        tokens[open] = issueToken(seats[open]);
        seats[open].claimed = true;
      }
    }
  }
  s.moves = [];
  s.resigned = null;
  s.seats = seats;
  s.status = "playing";
  s.timed_out = null;
  s.result = null;
  s.draw_offer = null;
  s.draw_offers = { w: 0, b: 0 };
  s.idle_forfeit = null;
  startClock(s, now);
  s.rev = (s.rev || 0) + 1;
  return { ok: true, seat_tokens: tokens };
}

module.exports = {
  create, view, join, ready, unready, leave, start, offerDraw, respondDraw, claimDraw,
  makeMove, resign, newGame, pgnWithHeaders,
  safeWebhook, validAgent, validAgentKeyHash, issuedTokens, ownerToken, statusOf, outcome, seatOpen,
  resolveClock, resolveDrawOffer, resolveLazy, nextDeadline, clockView, NAME,
};
