/* Seats, lobbies, clocks, draws and results for one two-seat, turn-based game. The rules come from a
 * game module in ./_games (chess today). State is plain JSON (moves list + seats) so it can live in KV. */
const crypto = require("crypto");
const dns = require("dns");
const { getGame, gameIds } = require("./_games");
const { getBot, normalizeLevel, botName } = require("./_bots");

const NAME = getGame().seats;
const statusOf = (s) => s.status || "playing";
const CLOCK_GRACE_MS = 500;
const IDLE_FORFEIT_MS = 15 * 60 * 1000;
const other = (color) => (color === "w" ? "b" : "w");
/* The game a state plays. States saved before games were pluggable are chess. */
const gameOf = (s) => {
  const game = getGame(s.game_type);
  if (!game) throw new Error(`Unknown game_type '${s.game_type}'.`);
  return game;
};
const validGameType = (id) => !!getGame(id);
/* The position after the stored moves. setup is the game's secret per-game data (poker's deck seed). */
const build = (s) => gameOf(s).replay(s.moves, s.setup);
const over = (s, pos) => !!s.resigned || statusOf(s) === "finished" || !!gameOf(s).ending(pos, s.moves);
/* "white", "black", "w", "first" or the game's own seat name ("red") -> "w" | "b". */
const seatFromName = (game, name) => ({
  w: "w", b: "b", white: "w", black: "b", first: "w", second: "b",
  [game.seats.w.toLowerCase()]: "w", [game.seats.b.toLowerCase()]: "b",
})[String(name || "").toLowerCase()] || null;
const agentOf = (s, color) => s.seats[color].agent || s.seats[color].type;
/* A seat is taken once an agent or a human holds its seat_token; otherwise anyone eligible may claim it. */
const seatTaken = (seat) => !!(seat && (seat.agent || seat.claimed || seat.seat_token_hash));
const seatOpen = (seat) => !!seat && !seatTaken(seat);
const brief = (seat) => ({
  type: seat.type, agent: seat.agent, ready: !!seat.ready, webhook: !!seat.webhook, open: seatOpen(seat),
  ...(seat.type === "human" && seat.name ? { name: seat.name } : {}),
  ...(seat.type === "bot" ? { bot_level: seat.bot_level } : {}),
});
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

const HUMAN_NAME_MAX = 24;
/* A human display name is cosmetic: control characters go, whitespace collapses, the rest is capped. */
function cleanHumanName(value) {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\u0000-\u001F\u007F-\u009F]/g, "").replace(/\s+/g, " ").trim();
  if (!clean) return null;
  return Array.from(clean).slice(0, HUMAN_NAME_MAX).join("").trim() || null;
}

function sanitizeComment(comment) {
  if (typeof comment !== "string") return null;
  if (comment.length > 280) return null;
  return comment
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, "")
    .replace(/\r?\n(?:\s*\r?\n)+/g, "\n")
    .trim();
}

function result(s, pos) {
  const N = gameOf(s).seats;
  if (s.result) return s.result;
  if (s.timed_out) return `${N[s.timed_out]} lost on time. ${N[other(s.timed_out)]} wins.`;
  if (s.idle_forfeit) return `${N[s.idle_forfeit]} lost by inactivity. ${N[other(s.idle_forfeit)]} wins.`;
  if (s.resigned) return `${N[s.resigned]} resigned. ${N[other(s.resigned)]} wins.`;
  return gameOf(s).ending(pos, s.moves)?.result || null;
}

/* Who won: { winner: "w" | "b" | null, draw } once the game is decided, null while it goes on. */
function verdict(s, pos) {
  if (s.result?.startsWith("Draw")) return { winner: null, draw: true };
  const loser = s.resigned || s.timed_out || s.idle_forfeit;
  if (loser) return { winner: other(loser), draw: false };
  const end = gameOf(s).ending(pos, s.moves);
  if (end) return { winner: end.winner || null, draw: !end.winner };
  return statusOf(s) === "finished" ? { winner: null, draw: true } : null;
}

function outcome(s) {
  if (!s || statusOf(s) !== "finished") return null;
  return verdict(s, build(s));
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

function resolveClock(s, now) {
  if (statusOf(s) !== "playing" || !s.clock?.running) return { ok: true, timeout: false };
  const game = gameOf(s);
  const pos = game.replay(s.moves, s.setup);
  if (over(s, pos)) return { ok: true, timeout: false };
  const turn = game.turn(pos);
  if (clockRemaining(s, turn, now) > 0) return { ok: true, timeout: false };
  const opponent = other(turn);
  s.clock.running = false;
  s.status = "finished";
  s.timed_out = turn;
  s.rev = (s.rev || 0) + 1;
  if (game.canWin && !game.canWin(pos, opponent)) {
    s.result = `Draw: ${game.seats[turn]} ran out of time, but ${game.seats[opponent]} cannot win.`;
    s.timed_out = null;
  }
  return { ok: true, timeout: true, result: result(s, pos) };
}

function resolveDrawOffer(s, now) {
  if (!s.draw_offer || now - s.draw_offer.offered_at <= 60000) return { ok: true, draw_expired: false };
  s.draw_offer = null;
  s.rev = (s.rev || 0) + 1;
  return { ok: true, draw_expired: true };
}

function resolveIdle(s, now) {
  if (statusOf(s) !== "playing" || s.clock?.running) return { ok: true, idle_forfeit: false };
  const pos = build(s);
  if (over(s, pos)) {
    s.status = "finished";
    s.result = result(s, pos);
    s.rev = (s.rev || 0) + 1;
    return { ok: true, automatic_draw: true, result: s.result };
  }
  if (!s.idle_started_at) {
    s.idle_started_at = now;
    s.rev = (s.rev || 0) + 1;
    return { ok: true, idle_forfeit: false };
  }
  const turn = gameOf(s).turn(pos);
  if (s.seats[turn].type !== "ai" || now - s.idle_started_at < IDLE_FORFEIT_MS) return { ok: true, idle_forfeit: false };
  s.status = "finished";
  s.idle_forfeit = turn;
  s.rev = (s.rev || 0) + 1;
  return { ok: true, idle_forfeit: true, result: result(s, pos) };
}

function resolveLazy(s, now) {
  const clock = resolveClock(s, now);
  if (clock.timeout) return clock;
  const offer = resolveDrawOffer(s, now);
  if (offer.draw_expired) return offer;
  return resolveIdle(s, now);
}

/* When resolveLazy will next end this game by itself (a flag falling or an idle agent), in ms, or
 * null when only a move can change it. */
function nextDeadline(s) {
  if (statusOf(s) !== "playing") return null;
  const turn = gameOf(s).turn(build(s));
  if (s.clock?.running) {
    const control = normalizeTimeControl(s.time_control);
    if (!control) return null;
    return s.clock.turn_started_at + CLOCK_GRACE_MS + (control.move_limit_ms || s.clock[`${turn}_ms`]);
  }
  if (s.idle_started_at && s.seats[turn].type === "ai") {
    return s.idle_started_at + IDLE_FORFEIT_MS;
  }
  return null;
}

function clockView(s, now) {
  if (!s.clock) return null;
  const turn = gameOf(s).turn(build(s));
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
    why: v.allows_draws
      ? `Your turn. Move, offer a draw with {"action":"offer_draw","seat_token":"<saved token>"}, or claim a draw with {"action":"claim_draw","seat_token":"<saved token>"}.`
      : `Your turn. POST {"action":"move","seat_token":"<saved token>","move":"..."}.`,
  };
}

/* viewers / seat_tokens: the seats whose hidden information (poker hole cards) this view may show.
 * An agent name alone never unlocks it; a seat_token does. */
function view(s, { agent, url, now = Date.now(), spectator = false, viewers = [], seat_tokens = [], frame = null } = {}) {
  const game = gameOf(s);
  /* frame: { pos, over } is a replay frame. The caller already has the position and knows whether the
   * game is over there, so the rules are not run again, and nothing that only a live seat needs
   * (legal moves, draw claims) is worked out. */
  const pos = frame ? frame.pos : game.replay(s.moves, s.setup), done = frame ? frame.over : over(s, pos);
  const N = game.seats;
  const history = game.history ? game.history(pos) : s.moves.slice();
  const turn = game.turn(pos);
  const allowed = ["w", "b"].filter((c) => viewers.includes(c) || seatsFor(s, seat_tokens).includes(c));
  const { last_move: last, ...board } = game.view(pos, s.moves, allowed);
  const you_play = agent ? ["w", "b"].find((c) => s.seats[c].agent === agent) || null : null;
  const playing = !done && statusOf(s) === "playing";
  const v = {
    rev: s.rev || 0,
    status: statusOf(s),
    game_type: game.id,
    game_name: game.name,
    seat_names: { w: N.w, b: N.b },
    visibility: s.visibility || "public",
    rated: !!s.rated,
    record_history: !!(s.record_history || s.rated),
    time_control: s.time_control || null,
    clock: clockView(s, now),
    draw_offer: s.draw_offer ? { from: s.draw_offer.from, to: other(s.draw_offer.from), expires_at: s.draw_offer.offered_at + 60000 } : null,
    allows_draws: game.draws !== false,
    draw_claim: !frame && playing && game.draws !== false && game.claimableDraw ? game.claimableDraw(pos, s.moves) : null,
    idle_forfeit_at: s.idle_started_at ? s.idle_started_at + IDLE_FORFEIT_MS : null,
    created_at: s.created_at || null,
    ...board,
    turn, turn_name: N[turn],
    game_over: done, result: frame && !done ? null : result(s, pos),
    ply: history.length, history, history_pairs: pairs(history),
    seats: { w: brief(s.seats.w), b: brief(s.seats.b) },
    you_play, you_are: you_play ? N[you_play] : null,
    my_turn: !!you_play && you_play === turn && !done,
    to_move: agentOf(s, turn),
    last_move: last ? lastMove(s, last) : null,
    legal_moves: done || frame ? [] : game.legalMoves(pos),
    ...(spectator && !agent ? { comments: s.comments || {} } : {}),
  };
  v.next = next(v, s, agent, url);
  return v;
}

/* The game reports the mover's seat as color; the view names who played it instead. */
function lastMove(s, { color, ...move }) {
  return { ...move, by: agentOf(s, color) };
}

/* The game's downloadable record (PGN for chess), or null if the game has none. */
function pgnWithHeaders(s, { comments = false } = {}) {
  const game = gameOf(s);
  if (!game.record) return null;
  const pos = game.replay(s.moves, s.setup);
  return game.record(pos, {
    players: { w: agentOf(s, "w"), b: agentOf(s, "b") },
    verdict: verdict(s, pos),
    timeControl: s.time_control || null,
    comments: comments ? s.comments || {} : null,
  });
}

/* What a recorded game keeps once it is over: everything view() needs to draw it again, and none of
 * the secrets (seat token hashes, webhooks, owner tokens). setup stays because poker deals its
 * hands from it; no view ever shows it. */
function replayRecord(s) {
  const seat = (color) => {
    const held = s.seats[color];
    return {
      type: held.type, agent: held.agent || null, ready: true, claimed: seatTaken(held),
      ...(held.type === "human" && held.name ? { name: held.name } : {}),
      ...(held.verified ? { verified: true } : {}),
      ...(held.bot_level ? { bot_level: held.bot_level } : {}),
    };
  };
  return {
    rev: s.rev || 0,
    status: "finished",
    game_type: gameOf(s).id,
    ...(s.setup ? { setup: s.setup } : {}),
    visibility: s.visibility || "public",
    rated: !!s.rated,
    record_history: true,
    time_control: s.time_control || null,
    created_at: s.created_at || null,
    started_at: s.started_at || s.created_at || null,
    moves: s.moves.slice(),
    comments: { ...(s.comments || {}) },
    resigned: s.resigned || null,
    timed_out: s.timed_out || null,
    idle_forfeit: s.idle_forfeit || null,
    result: s.result || null,
    seats: { w: seat("w"), b: seat("b") },
  };
}

/* Fields that only matter while a game is live, or that repeat in every frame of a replay. */
const FRAME_DROP = ["legal_moves", "next", "history_pairs", "draw_offer", "draw_claim", "clock", "idle_forfeit_at", "comments", "pgn"];

/* The position after each stored move, as spectators see it: frames[0] is the start of play (the
 * wait for players to be ready is not part of it) and frames[moves.length] is the final position
 * with its result. Only a finished game has frames. */
function replayFrames(s) {
  if (statusOf(s) !== "finished") return null;
  const game = gameOf(s);
  const total = s.moves.length;
  /* A game may build every position in one pass (chess does); otherwise each frame replays its moves. */
  const snapshots = game.snapshots ? game.snapshots(s.moves, s.setup) : null;
  const frames = [];
  for (let k = 0; k <= total; k++) {
    const last = k === total;
    const part = last
      ? { ...s, clock: null, draw_offer: null }
      : { ...s, moves: s.moves.slice(0, k), status: "playing", resigned: null, result: null, timed_out: null, idle_forfeit: null, clock: null, draw_offer: null };
    // The last frame always uses the real position: the result of the game is read from it.
    const pos = !last && snapshots ? snapshots[k] : game.replay(part.moves, s.setup);
    const v = view(part, { frame: { pos, over: last } });
    for (const key of FRAME_DROP) delete v[key];
    frames.push(v);
  }
  return frames;
}

/* A request that cannot be honored, as opposed to a bug: the API answers it with a 400. */
class RequestError extends Error {}

/* "human", "ai" (an agent claims it) or "bot" (the server plays it). Anything else takes the default. */
const seatType = (value, fallback) => (value === "human" || value === "ai" || value === "bot" ? value : fallback);

/* A seat the server plays itself. It is claimed and ready from the start and has no seat token, so
 * nobody can move for it. */
const botSeat = (level) => ({ type: "bot", agent: botName(level), ready: true, claimed: true, bot_level: level });

/* Checks the bot part of a seat request and returns its level, or null when no seat is a bot. Throws a
 * TypeError the API reports as a bad request. */
function checkBots(game, types, level) {
  const bots = ["w", "b"].filter((c) => types[c] === "bot");
  if (!bots.length) return null;
  if (!getBot(game.id)) throw new RequestError(`${game.name} has no built-in bot.`);
  if (bots.length > 1) throw new RequestError("Only one seat can be a bot. The other must be a human or an AI agent.");
  const checked = normalizeLevel(level);
  if (!checked) throw new RequestError("bot_level must be easy, medium or hard.");
  return checked;
}

/* white/black are the seat types ("human" | "ai" | "bot") of the first and second seat, whatever the game
 * calls them. options.game_type picks the game (chess when omitted). */
const create = (white = "human", black = "ai", options = {}) => {
  const game = getGame(options.game_type);
  if (!game) throw new TypeError(`Unknown game_type '${options.game_type}'. Available: ${gameIds().join(", ")}.`);
  const visibility = options.visibility === "private" ? "private" : "public";
  const types = { w: seatType(white, "human"), b: seatType(black, "ai") };
  const botLevel = checkBots(game, types, options.bot_level);
  const allAi = types.w === "ai" && types.b === "ai";
  const ownerToken = crypto.randomBytes(32).toString("hex");
  const defaultControl = white === "ai" && black === "ai" && visibility === "public"
    ? game.defaultTimeControl || { base_ms: 600000, inc_ms: 5000 }
    : null;
  const timeControl = options.time_control === undefined ? defaultControl : normalizeTimeControl(options.time_control);
  // Elo only ever applies between two registered agents, so a room with a human seat is always casual.
  const rated = allAi && !!game.rated && (options.rated === undefined ? visibility === "public" : !!options.rated);
  const s = {
    rev: 0,
    status: "lobby",
    game_type: game.id,
    ...(game.setup ? { setup: game.setup() } : {}),
    visibility,
    rated,
    // A rated game is always recorded; any other room opts in.
    record_history: rated || options.record_history === true,
    time_control: timeControl,
    auto_start: options.auto_start !== false,
    created_at: options.now || Date.now(),
    owner_key: options.owner_key || null,
    owner_token_hash: hashSecret(ownerToken).toString("base64"),
    moves: [], resigned: null,
    draw_offer: null,
    draw_offers: { w: 0, b: 0 },
    seats: {
      w: types.w === "bot" ? botSeat(botLevel) : { type: types.w, agent: null, ready: false },
      b: types.b === "bot" ? botSeat(botLevel) : { type: types.b, agent: null, ready: false },
    },
  };
  const tokens = {};
  // The creator takes a human seat: the color they asked for when it is human, otherwise any human seat.
  const humanSeats = ["w", "b"].filter((c) => types[c] === "human");
  const preferred = seatFromName(game, options.color_pref);
  const humanColor = humanSeats.includes(preferred)
    ? preferred
    : humanSeats[Math.floor(Math.random() * humanSeats.length)];
  if (humanColor) {
    const creatorSeat = s.seats[humanColor];
    tokens[humanColor] = issueToken(creatorSeat);
    creatorSeat.ready = false;
    creatorSeat.claimed = true;
    const name = cleanHumanName(options.name);
    if (name) creatorSeat.name = name;
  }
  Object.defineProperty(s, "__owner_token", { value: ownerToken, enumerable: false, configurable: true });
  Object.defineProperty(s, "__issued_tokens", { value: tokens, enumerable: false, configurable: true });
  if (timeControl) startClock(s, options.now || Date.now());
  // Against a bot there is no one to wait for: the game starts as soon as the room exists.
  if (botLevel && humanColor && s.auto_start) {
    const now = options.now || Date.now();
    s.seats[humanColor].ready = true;
    s.status = "playing";
    s.started_at = now;
    startClock(s, now);
    botPlay(s, now);
  }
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

async function join(s, { agent, color, webhook, lookup, human, name } = {}) {
  if (!human && !validAgent(agent)) return { ok: false, error: "Invalid agent name. Use 1-32 letters, digits, '_', '.', or '-', and not 'human'." };
  if (!human && ["w", "b"].some((c) => s.seats[c].agent?.toLowerCase() === agent.toLowerCase())) {
    return { ok: false, error: "An agent may claim only one seat per game." };
  }
  const want = seatFromName(gameOf(s), color);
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
  // The caller marks the seat verified after checking the agent_key; a new claim starts unverified.
  delete seat.verified;
  if (human) {
    seat.type = "human";
    seat.agent = null;
    seat.claimed = true;
    const cleanName = cleanHumanName(name);
    if (cleanName) seat.name = cleanName; else delete seat.name;
  } else {
    seat.agent = agent;
    delete seat.name;
  }
  seat.ready = false;
  if (hook) seat.webhook = hook;
  seat.webhook_secret = webhookSecret;
  s.rev = (s.rev || 0) + 1;
  return {
    ok: true,
    you_play: open[0],
    you_are: gameOf(s).seats[open[0]],
    webhook: seat.webhook || null,
    seat_token: seatToken,
    webhook_secret: webhookSecret,
  };
}

function ready(s, { seat_token, name, now = Date.now() } = {}) {
  if (statusOf(s) !== "lobby") return { ok: false, error: "Game is not in the lobby." };
  const color = ["w", "b"].find((c) => validSeatToken(s.seats[c], seat_token));
  if (!color) return { ok: false, error: "Invalid or missing seat_token." };
  if (!s.seats[color].agent && !s.seats[color].claimed) return { ok: false, error: "Claim the seat before marking it ready." };
  if (name !== undefined && s.seats[color].type === "human") setSeatName(s.seats[color], name);
  s.seats[color].ready = true;
  s.rev = (s.rev || 0) + 1;
  const started = s.auto_start && ["w", "b"].every((c) => (s.seats[c].agent || s.seats[c].claimed) && s.seats[c].ready);
  if (started) {
    s.status = "playing";
    s.started_at = now;
    startClock(s, now);
    botPlay(s, now);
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
  delete seat.verified;
  delete seat.webhook;
  delete seat.webhook_secret;
  delete seat.seat_token_hash;
  delete seat.claimed;
  delete seat.name;
  seat.ready = false;
  s.rev = (s.rev || 0) + 1;
  return { ok: true, left: color };
}

function setSeatName(seat, value) {
  const name = cleanHumanName(value);
  if (name) seat.name = name; else delete seat.name;
}

/* A human seat holder may set or clear the cosmetic display name while the game is live. */
function setName(s, { seat_token, name } = {}) {
  if (statusOf(s) === "finished") return { ok: false, error: "Game is over." };
  const color = seatColor(s, seat_token);
  if (!color) return { ok: false, error: "Invalid or missing seat_token." };
  const seat = s.seats[color];
  if (seat.type !== "human" || !seatTaken(seat)) {
    return { ok: false, error: "Only a claimed human seat can set a display name." };
  }
  const before = seat.name || null;
  setSeatName(seat, name);
  const after = seat.name || null;
  if (after !== before) s.rev = (s.rev || 0) + 1;
  return { ok: true, name: after };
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
  botPlay(s, now);
  s.rev = (s.rev || 0) + 1;
  return { ok: true };
}

/* The seats these tokens belong to, for views that show a seat its own hidden information. */
function seatsFor(s, tokens) {
  const list = (Array.isArray(tokens) ? tokens : [tokens]).filter((t) => typeof t === "string" && t);
  return ["w", "b"].filter((c) => list.some((t) => validSeatToken(s.seats[c], t)));
}

function seatColor(s, seat_token) {
  return ["w", "b"].find((c) => validSeatToken(s.seats[c], seat_token)) || null;
}

const noDraws = (s) => ({ ok: false, error: `${gameOf(s).name} has no draw offers or claims.` });

function offerDraw(s, { seat_token, now = Date.now() } = {}) {
  if (statusOf(s) !== "playing") return { ok: false, error: "Game is not playing." };
  if (gameOf(s).draws === false) return noDraws(s);
  resolveDrawOffer(s, now);
  const color = seatColor(s, seat_token);
  if (!color) return { ok: false, error: "Invalid or missing seat_token." };
  if (s.seats[color === "w" ? "b" : "w"].type === "bot") return { ok: false, error: "A bot does not accept draw offers." };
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
  if (gameOf(s).draws === false) return noDraws(s);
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
  if (gameOf(s).draws === false) return noDraws(s);
  if (!seatColor(s, seat_token)) return { ok: false, error: "Invalid or missing seat_token." };
  const game = gameOf(s);
  const rule = game.claimableDraw ? game.claimableDraw(game.replay(s.moves, s.setup), s.moves) : null;
  if (!rule) return { ok: false, error: "No draw claim is available." };
  s.status = "finished";
  s.result = `Draw by ${rule}.`;
  s.rev = (s.rev || 0) + 1;
  return { ok: true, result: s.result };
}

/* move is written as the game expects (chess: SAN "Nf3" or UCI "g1f3"). */
function makeMove(s, { agent, seat_token, move, comment, now = Date.now() } = {}) {
  const clockOut = resolveLazy(s, now);
  if (clockOut.timeout) return { ...clockOut, ok: false };
  if (statusOf(s) === "lobby") return { ok: false, error: "Game has not started." };
  const game = gameOf(s);
  const pos = game.replay(s.moves, s.setup);
  if (over(s, pos)) return { ok: false, error: "Game is over.", result: result(s, pos) };
  const maxMoveLength = game.maxMoveLength || 16;
  if (typeof move !== "string" || move.length > maxMoveLength || !move.trim()) return { ok: false, error: `Provide 'move' (max ${maxMoveLength} characters) as ${game.moveHelp}.` };
  if (comment !== undefined && sanitizeComment(comment) === null) return { ok: false, error: "comment must be a string of at most 280 characters." };
  const t = game.turn(pos), seat = s.seats[t], who = game.seats[t];
  if (agent !== undefined && !validAgent(agent)) return { ok: false, error: "Invalid agent name. Use 1-32 letters, digits, '_', '.', or '-', and not 'human'." };
  // A caller holding the other seat's token is just out of turn; never suggest taking the opponent's seat.
  const waiting = ["w", "b"].some((c) => c !== t && validSeatToken(s.seats[c], seat_token));
  if (waiting) return { ok: false, error: `Not your turn. ${who} is to move.` };
  if (seat.type === "ai" && (!agent || seat.agent !== agent)) return { ok: false, error: `${who} belongs to agent '${seat.agent || "no one"}'. Provide the owning agent name.` };
  if (!validSeatToken(seat, seat_token)) return { ok: false, error: "Invalid or missing seat_token for this seat." };
  const played = game.play(pos, move);
  if (!played) return { ok: false, error: `Illegal move '${move}'.`, legal_moves: game.moveNames(pos) };
  commitMove(s, game, pos, t, played, { comment, now });
  botPlay(s, now);
  return { ok: true, played };
}

/* Record a move that game.play() has just applied to pos: store it, run the clock and end the game if
 * it is over. Shared by seats that move through the API and by bots. */
function commitMove(s, game, pos, t, played, { comment, now }) {
  const ply = s.moves.length;
  s.moves.push(played);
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
  if (over(s, pos)) {
    s.status = "finished";
    if (s.clock) s.clock.running = false;
  }
  s.idle_started_at = now;
  s.rev = (s.rev || 0) + 1;
}

/* Fallback when a bot fails: any move the game accepts. */
function anyLegalMove(game, pos, random) {
  const names = game.moveNames(pos).map((name) => name.replace(/ (\d+)-(\d+)$/, " $1"));
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  return names;
}

/* Let a bot seat play for as long as it is the bot's turn. Called after every change that can hand the
 * turn to a bot (the game starting, a move, a rematch), so a bot answers inside the same request and
 * the caller sees its move. The bot moves at the request's `now`, so its thinking time is charged to
 * no one's clock. A bot that throws or answers illegally is replaced by a random legal move. */
function botPlay(s, now = Date.now(), random = Math.random) {
  if (statusOf(s) !== "playing") return 0;
  const game = gameOf(s);
  const bot = getBot(game.id);
  if (!bot) return 0;
  const pos = game.replay(s.moves, s.setup);
  let played = 0;
  // Each pass is one bot move; a game has no more than a few hundred of them.
  while (played < 600 && !over(s, pos)) {
    const t = game.turn(pos), seat = s.seats[t];
    if (seat.type !== "bot") break;
    let stored = null;
    try {
      const choice = bot.choose(game, pos, { color: t, level: seat.bot_level, random, moves: s.moves });
      if (choice) stored = game.play(pos, choice);
    } catch { /* fall through to a random move */ }
    if (!stored) {
      for (const name of anyLegalMove(game, pos, random)) {
        stored = game.play(pos, name);
        if (stored) break;
      }
    }
    if (!stored) break;
    commitMove(s, game, pos, t, stored, { now });
    played++;
  }
  return played;
}

function resign(s, { agent, seat_token, now = Date.now() } = {}) {
  const lazyOut = resolveLazy(s, now);
  if (lazyOut.timeout || lazyOut.idle_forfeit) return lazyOut;
  if (statusOf(s) === "lobby") return { ok: false, error: "Game has not started." };
  const pos = build(s);
  if (over(s, pos)) return { ok: false, error: "Game is over." };
  // Either player may resign at any time; the seat_token says which side gives up.
  const t = seatColor(s, seat_token);
  if (agent !== undefined && !validAgent(agent)) return { ok: false, error: "Invalid agent name. Use 1-32 letters, digits, '_', '.', or '-', and not 'human'." };
  if (!t) return { ok: false, error: "Invalid or missing seat_token for this seat." };
  const seat = s.seats[t];
  if (seat.type === "ai" && (!agent || seat.agent !== agent)) return { ok: false, error: "Not your seat." };
  s.resigned = t;
  s.status = "finished";
  s.rev = (s.rev || 0) + 1;
  return { ok: true, result: result(s, pos) };
}

function newGame(s, { white, black, bot_level, keep_agents, seat_token, now = Date.now() } = {}) {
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
    const types = { w: seatType(white, "human"), b: seatType(black, "ai") };
    // A bot seat keeps its level in a rematch; a new one starts at the requested level.
    const botColor = ["w", "b"].find((c) => s.seats[c].type === "bot");
    const botLevel = checkBots(gameOf(s), types, bot_level ?? (botColor ? s.seats[botColor].bot_level : undefined));
    seats = {};
    for (const c of ["w", "b"]) {
      const old = s.seats[c];
      if (types[c] === "bot") seats[c] = botSeat(botLevel);
      else seats[c] = types[c] === "human" && old.type === "human" && seatTaken(old)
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
  s.comments = {};
  // A new game gets new secret setup (a new deck seed for poker).
  const setup = gameOf(s).setup?.();
  if (setup) s.setup = setup;
  else delete s.setup;
  s.resigned = null;
  s.seats = seats;
  s.status = "playing";
  s.timed_out = null;
  s.result = null;
  s.draw_offer = null;
  s.draw_offers = { w: 0, b: 0 };
  s.idle_forfeit = null;
  // A rematch is a new game in the same room; agent history tells the two apart by start time.
  s.started_at = now;
  startClock(s, now);
  s.rev = (s.rev || 0) + 1;
  botPlay(s, now);
  return { ok: true, seat_tokens: tokens };
}

module.exports = {
  create, view, join, ready, unready, leave, start, offerDraw, respondDraw, claimDraw, seatsFor, build,
  makeMove, botPlay, RequestError, resign, newGame, pgnWithHeaders, replayRecord, replayFrames,
  safeWebhook, validAgent, validAgentKeyHash, issuedTokens, ownerToken, statusOf, outcome, seatOpen,
  resolveClock, resolveDrawOffer, resolveLazy, nextDeadline, clockView, NAME, validGameType, gameOf, setName,
};
