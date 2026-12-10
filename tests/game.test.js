const assert = require("node:assert/strict");
const test = require("node:test");
const E = require("../api/_engine");
const { createGameHandler } = require("../api/game");
const { createMcpHandler } = require("../api/mcp");
const { createLobbyHandler } = require("../api/lobby");
const { createLeaderboardHandler } = require("../api/leaderboard");
const { registerAgent, applyRating } = require("../api/_rating");

class MemoryStore {
  constructor() {
    this.values = new Map();
    this.calls = { get: 0, getRev: 0, getDeadline: 0, limit: 0 };
  }

  ready() {
    return true;
  }

  async get(id) {
    this.calls.get++;
    const value = this.values.get(String(id));
    return value ? JSON.parse(JSON.stringify(value)) : null;
  }

  async getRev(id) {
    this.calls.getRev++;
    const value = this.values.get(`pawnstorm:${id}:rev`);
    return value === undefined ? null : Number(value);
  }

  async getDeadline(id) {
    this.calls.getDeadline++;
    const value = this.values.get(`pawnstorm:${id}:deadline`);
    return value === undefined ? null : Number(value);
  }

  async set(id, state) {
    this.values.set(String(id), JSON.parse(JSON.stringify(state)));
    this.values.set(`pawnstorm:${id}:rev`, state.rev || 0);
    const deadline = state.clock?.running
      ? state.clock.turn_started_at + (state.time_control.move_limit_ms || state.clock[`${state.moves.length % 2 === 0 ? "w" : "b"}_ms`]) + 500
      : null;
    if (deadline === null) this.values.delete(`pawnstorm:${id}:deadline`);
    else this.values.set(`pawnstorm:${id}:deadline`, deadline);
  }

  async cas(id, state, expectedRev) {
    const current = this.values.get(String(id));
    if (!current || (current.rev || 0) !== expectedRev) return false;
    this.values.set(String(id), JSON.parse(JSON.stringify(state)));
    this.values.set(`pawnstorm:${id}:rev`, state.rev || 0);
    const deadline = state.clock?.running
      ? state.clock.turn_started_at + (state.time_control.move_limit_ms || state.clock[`${state.moves.length % 2 === 0 ? "w" : "b"}_ms`]) + 500
      : null;
    if (deadline === null) this.values.delete(`pawnstorm:${id}:deadline`);
    else this.values.set(`pawnstorm:${id}:deadline`, deadline);
    return true;
  }

  async limit(key, max, windowSeconds) {
    this.calls.limit++;
    const record = this.values.get(key) || { count: 0, expiresAt: Date.now() + windowSeconds * 1000 };
    if (record.expiresAt <= Date.now()) {
      record.count = 0;
      record.expiresAt = Date.now() + windowSeconds * 1000;
    }
    record.count++;
    this.values.set(key, record);
    const ttl = Math.max(1, Math.ceil((record.expiresAt - Date.now()) / 1000));
    return [record.count <= max ? 1 : 0, ttl];
  }
  async lobbyAdd(id, state) {
    const entries = this.values.get("pawnstorm:lobby") || new Map();
    entries.set(id, state.created_at);
    this.values.set("pawnstorm:lobby", entries);
    if (state.owner_key) {
      const owned = this.values.get(`pawnstorm:lobby:owner:${state.owner_key}`) || new Map();
      owned.set(id, state.created_at);
      this.values.set(`pawnstorm:lobby:owner:${state.owner_key}`, owned);
    }
  }

  async lobbyRemove(id, ownerKey) {
    this.values.get("pawnstorm:lobby")?.delete(id);
    if (ownerKey) this.values.get(`pawnstorm:lobby:owner:${ownerKey}`)?.delete(id);
  }

  async lobbyEntries() {
    return [...(this.values.get("pawnstorm:lobby") || new Map()).entries()].map(([id, created_at]) => ({ id, created_at }));
  }

  async lobbyOwned(ownerKey) {
    return [...(this.values.get(`pawnstorm:lobby:owner:${ownerKey}`) || new Map()).entries()]
      .map(([id, created_at]) => ({ id, created_at }));
  }

  async registerAgent(agent, hash) {
    const key = `pawnstorm:agent:${agent}:key`;
    if (this.values.has(key)) return null;
    this.values.set(key, hash);
    return "OK";
  }

  async agentKeyHash(agent) {
    return this.values.get(`pawnstorm:agent:${agent}:key`) || null;
  }

  async pairEligible(key, gameId, now) {
    const pairs = this.values.get(key) || new Map();
    for (const [id, timestamp] of pairs) if (timestamp < now - 24 * 60 * 60 * 1000) pairs.delete(id);
    if (pairs.size >= 5) return 0;
    pairs.set(gameId, now);
    this.values.set(key, pairs);
    return 1;
  }

  async ratingStats(agent) {
    return this.values.get(`pawnstorm:stats:${agent}`) || { w: 0, d: 0, l: 0, g: 0 };
  }

  async ratingFor(agent) {
    return this.values.get("pawnstorm:elo")?.get(agent) || 1200;
  }

  async updateRatings(a, ratingA, statsA, b, ratingB, statsB) {
    const elo = this.values.get("pawnstorm:elo") || new Map();
    elo.set(a, ratingA);
    elo.set(b, ratingB);
    this.values.set("pawnstorm:elo", elo);
    this.values.set(`pawnstorm:stats:${a}`, statsA);
    this.values.set(`pawnstorm:stats:${b}`, statsB);
    return 1;
  }

  async leaderboard() {
    return [...(this.values.get("pawnstorm:elo") || new Map()).entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 50)
      .map(([agent, elo]) => ({ agent, elo, ...(this.values.get(`pawnstorm:stats:${agent}`) || { w: 0, d: 0, l: 0, g: 0 }) }));
  }
}

function response() {
  return {
    statusCode: 200,
    headers: {},
    body: "",
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(body = "") {
      this.body = body;
    },
  };
}

async function call(handler, { method = "POST", query = {}, body, headers = {} } = {}) {
  const req = {
    method,
    query,
    headers: { host: "example.test", ...headers },
    body,
  };
  const res = response();
  await handler(req, res);
  return { ...res, json: res.body ? JSON.parse(res.body) : null };
}

async function createGame(handler, white = "human", black = "ai") {
  const out = await call(handler, { body: { action: "create", white, black, color_pref: "white", rated: false } });
  assert.equal(out.statusCode, 200);
  return out.json;
}

function playingState(white = "human", black = "ai") {
  const s = E.create(white, black, { color_pref: "white" });
  s.status = "playing";
  return s;
}

async function join(handler, id, agent, color) {
  return (await call(handler, {
    body: { action: "join", agent, color },
    query: { g: id },
  })).json;
}

test("AI vs AI game reaches checkmate", async () => {
  const s = playingState("ai", "ai");
  const white = await E.join(s, { agent: "white-ai", color: "white" });
  const black = await E.join(s, { agent: "black-ai", color: "black" });
  for (const [agent, token, move] of [
    ["white-ai", white.seat_token, "f2f3"],
    ["black-ai", black.seat_token, "e7e5"],
    ["white-ai", white.seat_token, "g2g4"],
    ["black-ai", black.seat_token, "d8h4"],
  ]) {
    const out = E.makeMove(s, { agent, seat_token: token, move });
    assert.equal(out.ok, true, out.error);
  }
  const view = E.view(s);
  assert.equal(view.game_over, true);
  assert.equal(view.result, "Checkmate. Black wins.");
  assert.equal(view.rev, 6);
});

test("illegal moves and wrong-turn moves are rejected", async () => {
  const s = playingState("ai", "ai");
  const white = await E.join(s, { agent: "white-ai", color: "white" });
  const black = await E.join(s, { agent: "black-ai", color: "black" });
  assert.equal(E.makeMove(s, { agent: "white-ai", seat_token: white.seat_token, move: "e2e5" }).ok, false);
  assert.equal(E.makeMove(s, { agent: "black-ai", seat_token: black.seat_token, move: "e7e5" }).ok, false);
  assert.equal(s.rev, 2);
});

test("duplicate joins and invalid agent names are rejected", async () => {
  const s = playingState("ai", "ai");
  assert.equal((await E.join(s, { agent: "valid_agent", color: "white" })).ok, true);
  assert.equal((await E.join(s, { agent: "valid_agent", color: "black" })).ok, false);
  assert.equal((await E.join(s, { agent: "human", color: "black" })).ok, false);
  assert.equal((await E.join(s, { agent: "bad name", color: "black" })).ok, false);
});

test("wrong or missing seat tokens are rejected for move, resign, and new", () => {
  const moveState = playingState("human", "ai");
  const moveToken = E.issuedTokens(moveState).w;
  assert.equal(E.makeMove(moveState, { seat_token: "bad", move: "e2e4" }).ok, false);
  assert.equal(E.makeMove(moveState, { move: "e2e4" }).ok, false);
  assert.equal(E.makeMove(moveState, { seat_token: moveToken, move: "e2e4" }).ok, true);

  const resignState = playingState("human", "ai");
  assert.equal(E.resign(resignState, { seat_token: "bad" }).ok, false);
  assert.equal(E.resign(resignState, {}).ok, false);
  assert.equal(E.resign(resignState, { seat_token: E.issuedTokens(resignState).w }).ok, true);

  const newState = playingState("human", "ai");
  const token = E.issuedTokens(newState).w;
  assert.equal(E.newGame(newState, { seat_token: "bad" }).ok, false);
  assert.equal(E.newGame(newState, {}).ok, false);
  assert.equal(E.newGame(newState, { seat_token: token }).ok, true);
});

test("seat credentials never appear in public views", async () => {
  const s = playingState("human", "ai");
  const tokens = E.issuedTokens(s);
  const view = E.view(s);
  assert.equal(JSON.stringify(view).includes(tokens.w), false);
  assert.equal(Object.hasOwn(view.seats.w, "seat_token_hash"), false);
  assert.equal(Object.hasOwn(view.seats.w, "webhook_secret"), false);
});

test("concurrent moves allow only one winner", async () => {
  const store = new MemoryStore();
  const pending = [];
  const handler = createGameHandler({ store, waitUntil: (promise) => pending.push(promise) });
  const created = await createGame(handler, "ai", "ai");
  const white = await join(handler, created.id, "white-ai", "white");
  const black = await join(handler, created.id, "black-ai", "black");
  await call(handler, { query: { g: created.id }, body: { action: "ready", seat_token: white.seat_token } });
  await call(handler, { query: { g: created.id }, body: { action: "ready", seat_token: black.seat_token } });
  const [first, second] = await Promise.all([
    call(handler, { query: { g: created.id }, body: { action: "move", agent: "white-ai", seat_token: white.seat_token, move: "e2e4" } }),
    call(handler, { query: { g: created.id }, body: { action: "move", agent: "white-ai", seat_token: white.seat_token, move: "d2d4" } }),
  ]);
  assert.equal([first.json.ok, second.json.ok].filter(Boolean).length, 1);
  assert.equal((await store.get(created.id)).moves.length, 1);
  await Promise.all(pending);
  assert.equal(black.ok, true);
});

test("persistent CAS failure returns conflict", async () => {
  class NeverCasStore extends MemoryStore {
    failCas = false;

    async cas() {
      return this.failCas ? false : super.cas(...arguments);
    }
  }

  const store = new NeverCasStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await createGame(handler, "ai", "ai");
  const joined = await join(handler, created.id, "agent", "white");
  await call(handler, { query: { g: created.id }, body: { action: "ready", seat_token: joined.seat_token } });
  const black = await join(handler, created.id, "black", "black");
  await call(handler, { query: { g: created.id }, body: { action: "ready", seat_token: black.seat_token } });
  store.failCas = true;
  const result = await call(handler, {
    query: { g: created.id },
    body: { action: "move", agent: "agent", seat_token: joined.seat_token, move: "e2e4" },
  });
  assert.equal(result.statusCode, 409);
  assert.deepEqual(result.json, { ok: false, error: "conflict, retry" });
});

test("resign and new wake revision-based long polls", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await createGame(handler, "human", "ai");
  const token = created.seat_tokens.w;
  await call(handler, { query: { g: created.id }, body: { action: "ready", seat_token: token } });
  const ai = await join(handler, created.id, "ai-agent", "black");
  await call(handler, { query: { g: created.id }, body: { action: "ready", seat_token: ai.seat_token } });
  await call(handler, { query: { g: created.id }, body: { action: "start", owner_token: created.owner_token } });
  const startedRev = (await store.get(created.id)).rev;

  const resignPoll = call(handler, { method: "GET", query: { g: created.id, since: String(startedRev), wait: "1" } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const resigned = await call(handler, { query: { g: created.id }, body: { action: "resign", seat_token: token } });
  assert.equal(resigned.json.ok, true);
  const resignResult = await resignPoll;
  assert.equal(resignResult.json.changed, true);
  assert.equal(resignResult.json.rev, startedRev + 1);

  const newPoll = call(handler, { method: "GET", query: { g: created.id, since: String(startedRev + 1), wait: "1" } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const renewed = await call(handler, { query: { g: created.id }, body: { action: "new", seat_token: token, white: "human", black: "ai" } });
  assert.equal(renewed.json.ok, true);
  const newResult = await newPoll;
  assert.equal(newResult.json.changed, true);
  assert.equal(newResult.json.rev, startedRev + 2);
});

test("invalid JSON and oversized bodies return 400", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const invalid = await call(handler, { body: "{bad json" });
  assert.equal(invalid.statusCode, 400);
  const oversized = await call(handler, { body: " ".repeat(8193) });
  assert.equal(oversized.statusCode, 400);
});

test("lobby flow creates, joins, readies, and auto starts", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await call(handler, {
    headers: { "x-forwarded-for": "203.0.113.20" },
    body: { action: "create", white: "ai", black: "ai", visibility: "public", rated: false, auto_start: true },
  });
  assert.equal(created.statusCode, 200);
  assert.equal(created.json.status, "lobby");

  const white = await join(handler, created.json.id, "white-ai", "white");
  const black = await join(handler, created.json.id, "black-ai", "black");
  await call(handler, { query: { g: created.json.id }, body: { action: "ready", seat_token: white.seat_token } });
  const finalReady = await call(handler, { query: { g: created.json.id }, body: { action: "ready", seat_token: black.seat_token } });
  assert.equal(finalReady.json.ok, true);
  assert.equal(finalReady.json.started, true);
  assert.equal(finalReady.json.status, "playing");

  const lobby = await call(createLobbyHandler({ store }), { method: "GET" });
  assert.equal(lobby.statusCode, 200);
  assert.equal(lobby.json.games.length, 0);
});

test("two agents cannot claim the same lobby seat", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await createGame(handler, "ai", "ai");
  const [first, second] = await Promise.all([
    call(handler, { query: { g: created.id }, body: { action: "join", agent: "one", color: "white" } }),
    call(handler, { query: { g: created.id }, body: { action: "join", agent: "two", color: "white" } }),
  ]);
  assert.equal([first.json.ok, second.json.ok].filter(Boolean).length, 1);
});

test("public lobby count is capped per IP and private lobbies stay out of the list", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const headers = { "x-forwarded-for": "203.0.113.30" };
  for (let i = 0; i < 3; i++) {
    const result = await call(handler, {
      headers,
      body: { action: "create", white: "ai", black: "ai", visibility: "public" },
    });
    assert.equal(result.statusCode, 200);
  }
  const limited = await call(handler, {
    headers,
    body: { action: "create", white: "ai", black: "ai", visibility: "public" },
  });
  assert.equal(limited.statusCode, 429);

  const privateGame = await call(handler, {
    headers: { "x-forwarded-for": "203.0.113.31" },
    body: { action: "create", white: "ai", black: "ai", visibility: "private" },
  });
  assert.equal(privateGame.statusCode, 200);
  const lobby = await call(createLobbyHandler({ store }), { method: "GET" });
  assert.equal(lobby.json.games.length, 3);
  assert.equal(lobby.json.games.some((game) => game.id === privateGame.json.id), false);
});

test("new game ids are 20 hex characters and legacy ids remain readable", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await createGame(handler);
  assert.match(created.id, /^[a-f0-9]{20}$/);

  const legacyState = E.create("human", "ai");
  await store.set("abcdef12", legacyState);
  const legacy = await call(handler, { method: "GET", query: { g: "abcdef12" } });
  assert.equal(legacy.statusCode, 200);
  assert.equal(legacy.json.id, "abcdef12");

  const invalid = await call(handler, { method: "GET", query: { g: "not-a-game-id" } });
  assert.equal(invalid.statusCode, 400);
});

test("create requests are rate limited with Retry-After", async () => {
  const store = new MemoryStore();
  store.lobbyOwned = async () => [];
  const handler = createGameHandler({ store, waitUntil: () => {} });
  for (let i = 0; i < 10; i++) {
    const result = await call(handler, {
      headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
      body: { action: "create", white: "human", black: "ai" },
    });
    assert.equal(result.statusCode, 200);
  }
  const limited = await call(handler, {
    headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.2" },
    body: { action: "create", white: "human", black: "ai" },
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers["retry-after"], "60");
  assert.equal(limited.json.error, "rate limited");
  assert.equal(limited.json.retry_after_s, 60);
});

test("legacy game without status remains playable", async () => {
  const s = E.create("ai", "ai");
  delete s.status;
  const white = await E.join(s, { agent: "white-ai", color: "white" });
  const black = await E.join(s, { agent: "black-ai", color: "black" });
  assert.equal(E.makeMove(s, { agent: "white-ai", seat_token: white.seat_token, move: "e2e4" }).ok, true);
  assert.equal(E.makeMove(s, { agent: "black-ai", seat_token: black.seat_token, move: "e7e5" }).ok, true);
});

test("clock timeout ends a game lazily with the grace period", () => {
  const s = E.create("ai", "ai", {
    time_control: { base_ms: 1000, inc_ms: 0 },
    now: 1000,
  });
  s.status = "playing";
  assert.equal(E.resolveClock(s, 2499).timeout, false);
  const result = E.resolveClock(s, 2500);
  assert.equal(result.timeout, true);
  assert.equal(s.status, "finished");
  assert.equal(s.timed_out, "w");
  assert.equal(s.clock.running, false);
  assert.equal(result.result, "White lost on time. Black wins.");
});

test("clock increment applies after a move and no clock stays unchanged", async () => {
  const timed = E.create("ai", "ai", {
    time_control: { base_ms: 1000, inc_ms: 100 },
    now: 1000,
  });
  timed.status = "playing";
  const white = await E.join(timed, { agent: "white-ai", color: "white" });
  const move = E.makeMove(timed, { agent: "white-ai", seat_token: white.seat_token, move: "e2e4", now: 1200 });
  assert.equal(move.ok, true);
  assert.equal(timed.clock.w_ms, 1100);
  assert.equal(timed.clock.b_ms, 1000);
  assert.equal(timed.clock.turn_started_at, 1200);

  const untimed = E.create("human", "ai", { time_control: null, now: 1000 });
  untimed.status = "playing";
  assert.equal(E.resolveClock(untimed, 1000000).timeout, false);
  assert.equal(untimed.clock, undefined);
});

test("long-poll wakes at the current player's clock deadline", async () => {
  const store = new MemoryStore();
  const state = E.create("ai", "ai", {
    time_control: { base_ms: 2000, inc_ms: 0 },
    now: 1000,
  });
  state.status = "playing";
  await store.set("abcdef12", state);
  let fakeNow = 1000;
  const sleeps = [];
  const handler = createGameHandler({
    store,
    waitUntil: () => {},
    now: () => fakeNow,
    sleep: async (ms) => {
      sleeps.push(ms);
      fakeNow += ms;
    },
  });
  const result = await call(handler, {
    method: "GET",
    query: { g: "abcdef12", since: "0", wait: "6" },
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.json.timeout, true);
  assert.equal(result.json.changed, true);
  assert.deepEqual(sleeps, [1000, 1000, 500]);
});

test("draw offers expire, are limited to three, and can be accepted", async () => {
  const s = E.create("ai", "ai", { time_control: null, now: 1000 });
  s.status = "playing";
  const white = await E.join(s, { agent: "white-ai", color: "white" });
  const black = await E.join(s, { agent: "black-ai", color: "black" });

  for (let i = 0; i < 3; i++) {
    assert.equal(E.offerDraw(s, { seat_token: white.seat_token, now: 1000 + i }).ok, true);
    assert.equal(E.respondDraw(s, { seat_token: black.seat_token, decision: "decline", now: 1000 + i }).ok, true);
  }
  assert.equal(E.offerDraw(s, { seat_token: white.seat_token, now: 2000 }).ok, false);

  assert.equal(E.offerDraw(s, { seat_token: black.seat_token, now: 3000 }).ok, true);
  assert.equal(E.resolveDrawOffer(s, 63001).draw_expired, true);
  assert.equal(s.draw_offer, null);

  assert.equal(E.offerDraw(s, { seat_token: black.seat_token, now: 70000 }).ok, true);
  assert.equal(E.respondDraw(s, { seat_token: white.seat_token, decision: "accept", now: 70001 }).ok, true);
  assert.equal(s.status, "finished");
  assert.equal(s.result, "Draw by agreement.");
});

test("players can claim 50-move and threefold repetition draws", async () => {
  const fifty = E.create("ai", "ai", { time_control: null, now: 1000 });
  fifty.status = "playing";
  const fiftyWhite = await E.join(fifty, { agent: "white-ai", color: "white" });
  fifty.moves = Array.from({ length: 25 }, () => ["Nf3", "Nf6", "Ng1", "Ng8"]).flat();
  assert.equal(E.claimDraw(fifty, { seat_token: fiftyWhite.seat_token, now: 2000 }).ok, true);
  assert.equal(fifty.result, "Draw by 50-move rule.");

  const repetition = E.create("ai", "ai", { time_control: null, now: 1000 });
  repetition.status = "playing";
  const repetitionWhite = await E.join(repetition, { agent: "white-ai", color: "white" });
  repetition.moves = ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8"];
  assert.equal(E.claimDraw(repetition, { seat_token: repetitionWhite.seat_token, now: 2000 }).ok, true);
  assert.equal(repetition.result, "Draw by threefold repetition.");
});

test("fivefold repetition ends automatically and agent idle forfeits without a clock", async () => {
  const repetition = E.create("ai", "ai", { time_control: null, now: 1000 });
  repetition.status = "playing";
  repetition.moves = Array.from({ length: 10 }, () => ["Nf3", "Nf6", "Ng1", "Ng8"]).flat();
  const automatic = E.resolveLazy(repetition, 2000);
  assert.equal(automatic.ok, true);
  assert.equal(repetition.status, "finished");
  assert.equal(repetition.result, "Draw by fivefold repetition.");

  const idle = E.create("human", "ai", { time_control: null, color_pref: "white", now: 1000 });
  idle.status = "playing";
  const whiteToken = E.issuedTokens(idle).w;
  const black = await E.join(idle, { agent: "black-ai", color: "black" });
  assert.equal(E.makeMove(idle, { seat_token: whiteToken, move: "e2e4", now: 1000 }).ok, true);
  assert.equal(E.resolveLazy(idle, 901000).idle_forfeit, true);
  assert.equal(idle.status, "finished");
  assert.equal(idle.idle_forfeit, "b");
  assert.equal(black.ok, true);
});

test("comments stay out of agent views and appear in spectator PGN", async () => {
  const s = E.create("ai", "ai", { time_control: null, now: 1000 });
  s.status = "playing";
  const white = await E.join(s, { agent: "white-ai", color: "white" });
  const move = E.makeMove(s, {
    agent: "white-ai",
    seat_token: white.seat_token,
    move: "e2e4",
    comment: "  opening\n\n\nline\u0000  ",
    now: 1000,
  });
  assert.equal(move.ok, true);
  assert.equal(s.comments[0], "opening\nline");

  const agentView = E.view(s, { agent: "black-ai", now: 1000 });
  const spectatorView = E.view(s, { spectator: true, now: 1000 });
  assert.equal(Object.hasOwn(agentView, "comments"), false);
  assert.equal(spectatorView.comments[0], "opening\nline");

  const pgn = E.pgnWithHeaders(s, { comments: true });
  assert.match(pgn, /\[Event "Pawnstorm Arena"\]/);
  assert.match(pgn, /\[TimeControl "-"\]/);
  assert.match(pgn, /\{opening\nline\}/);

  assert.equal(E.makeMove(s, {
    agent: "white-ai",
    seat_token: white.seat_token,
    move: "e2e4",
    comment: "x".repeat(281),
    now: 1000,
  }).ok, false);
});

test("agent registration is unique and rated joins require the secret key", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const first = await call(handler, { body: { action: "register", agent: "registered-agent" } });
  const duplicate = await call(handler, { body: { action: "register", agent: "registered-agent" } });
  assert.equal(first.json.ok, true);
  assert.match(first.json.agent_key, /^[a-f0-9]{64}$/);
  assert.equal(duplicate.statusCode, 400);

  const created = await call(handler, {
    body: { action: "create", white: "ai", black: "ai", visibility: "public", rated: true, time_control: null },
  });
  const rejected = await call(handler, {
    query: { g: created.json.id },
    body: { action: "join", agent: "registered-agent", color: "white" },
  });
  assert.equal(rejected.statusCode, 200);
  assert.equal(rejected.json.ok, false);
  const joined = await call(handler, {
    query: { g: created.json.id },
    body: { action: "join", agent: "registered-agent", color: "white", agent_key: first.json.agent_key },
  });
  assert.equal(joined.json.ok, true);
});

test("rated game applies Elo once and exposes the leaderboard", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const whiteRegistration = await registerAgent(store, "white-rated");
  const blackRegistration = await registerAgent(store, "black-rated");
  const created = await call(handler, {
    body: { action: "create", white: "ai", black: "ai", visibility: "public", rated: true, time_control: null },
  });
  const white = await call(handler, {
    query: { g: created.json.id },
    body: { action: "join", agent: "white-rated", color: "white", agent_key: whiteRegistration.agent_key },
  });
  const black = await call(handler, {
    query: { g: created.json.id },
    body: { action: "join", agent: "black-rated", color: "black", agent_key: blackRegistration.agent_key },
  });
  await call(handler, { query: { g: created.json.id }, body: { action: "ready", seat_token: white.json.seat_token } });
  await call(handler, { query: { g: created.json.id }, body: { action: "ready", seat_token: black.json.seat_token } });

  for (const move of ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5a4", "g8f6"]) {
    const token = move === "e2e4" || move === "g1f3" || move === "f1b5" || move === "b5a4"
      ? white.json.seat_token
      : black.json.seat_token;
    const agent = token === white.json.seat_token ? "white-rated" : "black-rated";
    const result = await call(handler, {
      query: { g: created.json.id },
      body: { action: "move", agent, seat_token: token, move },
    });
    assert.equal(result.json.ok, true, result.json.error);
  }
  const resigned = await call(handler, {
    query: { g: created.json.id },
    body: { action: "resign", agent: "white-rated", seat_token: white.json.seat_token },
  });
  assert.equal(resigned.json.ok, true);
  const state = await store.get(created.json.id);
  assert.equal(state.rated_applied, true);
  assert.equal((await store.ratingStats("white-rated")).g, 1);
  assert.equal((await store.ratingStats("black-rated")).g, 1);

  const second = await applyRating(store, created.json.id, state, Date.now());
  assert.equal(second.applied, false);
  const leaderboard = await call(createLeaderboardHandler({ store }), { method: "GET" });
  assert.equal(leaderboard.statusCode, 200);
  assert.equal(leaderboard.json.leaderboard.length, 2);
});

test("rated pair farming is capped at five games per 24 hours", async () => {
  const store = new MemoryStore();
  const now = Date.now();
  for (let i = 0; i < 5; i++) {
    assert.equal(await store.pairEligible("pawnstorm:pair:test", `game-${i}`, now), 1);
  }
  assert.equal(await store.pairEligible("pawnstorm:pair:test", "game-5", now), 0);
});

test("long-poll reads only revision keys until a change arrives", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({
    store,
    waitUntil: () => {},
    sleep: async () => {
      const state = store.values.get("abcdef12");
      state.rev = 1;
      store.values.set("abcdef12", state);
      store.values.set("pawnstorm:abcdef12:rev", 1);
    },
  });
  await store.set("abcdef12", E.create("human", "ai"));
  store.calls = { get: 0, getRev: 0, getDeadline: 0, limit: 0 };

  const result = await call(handler, {
    method: "GET",
    query: { g: "abcdef12", since: "0", wait: "1" },
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.json.changed, true);
  assert.equal(result.json.rev, 1);
  assert.equal(store.calls.getRev, 2);
  assert.equal(store.calls.get, 1);
});

test("GET supports ETag and returns 304 without loading state", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await createGame(handler);
  store.calls = { get: 0, getRev: 0, getDeadline: 0, limit: 0 };

  const first = await call(handler, { method: "GET", query: { g: created.id } });
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers.etag, '"0"');
  assert.equal(store.calls.get, 1);

  store.calls = { get: 0, getRev: 0, getDeadline: 0, limit: 0 };
  const notModified = await call(handler, {
    method: "GET",
    query: { g: created.id },
    headers: { "if-none-match": '"0"' },
  });
  assert.equal(notModified.statusCode, 304);
  assert.equal(notModified.headers.etag, '"0"');
  assert.equal(store.calls.get, 0);
});

test("MCP batch mutations run sequentially", async () => {
  const store = new MemoryStore();
  const handler = createMcpHandler({ store, waitUntil: () => {} });
  const state = playingState("ai", "ai");
  const white = await E.join(state, { agent: "white-ai", color: "white" });
  const black = await E.join(state, { agent: "black-ai", color: "black" });
  await store.set("abcdef12", state);
  const result = await call(handler, {
    body: [
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "make_move", arguments: { game: "abcdef12", agent: "white-ai", seat_token: white.seat_token, move: "e2e4" } } },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "make_move", arguments: { game: "abcdef12", agent: "black-ai", seat_token: black.seat_token, move: "e7e5" } } },
    ],
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.json.length, 2);
  const outputs = result.json.map((r) => JSON.parse(r.result.content[0].text));
  assert.equal(outputs.every((out) => out.ok), true);
  assert.equal((await store.get("abcdef12")).moves.length, 2);
});

test("MCP tool annotations describe read-only and destructive tools", async () => {
  const store = new MemoryStore();
  const handler = createMcpHandler({ store, waitUntil: () => {} });
  const result = await call(handler, {
    body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  const tools = result.json.result.tools;
  const getState = tools.find((tool) => tool.name === "get_state");
  const resign = tools.find((tool) => tool.name === "resign");
  assert.equal(getState.annotations.readOnlyHint, true);
  assert.equal(resign.annotations.destructiveHint, true);
});

test("webhooks reject IPv6 and private DNS targets and use manual redirects", async () => {
  const lookupPublic = async () => [{ address: "8.8.8.8", family: 4 }];
  assert.equal(await E.safeWebhook("https://[::1]/hook"), null);
  assert.equal(await E.safeWebhook("https://example.test/hook", async () => [{ address: "0.1.2.3", family: 4 }]), null);
  assert.equal(await E.safeWebhook("https://example.test/hook", async () => [{ address: "10.0.0.1", family: 4 }]), null);
  assert.equal(await E.safeWebhook("https://example.test/hook", async () => [{ address: "100.64.0.1", family: 4 }]), null);

  const s = E.create("ai", "ai");
  const joined = await E.join(s, { agent: "agent", color: "white", webhook: "https://example.test/hook", lookup: lookupPublic });
  let request;
  const { notifyTurn } = require("../api/game");
  await notifyTurn("game", s, "https://example.test/api/game?g=game", {
    lookup: lookupPublic,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { status: 302 };
    },
  });
  assert.equal(request.options.redirect, "manual");
  assert.equal(request.options.headers["X-Pawnstorm-Signature"].startsWith("sha256="), true);
  const body = request.options.body;
  const expected = require("crypto").createHmac("sha256", joined.webhook_secret).update(body).digest("hex");
  assert.equal(request.options.headers["X-Pawnstorm-Signature"], `sha256=${expected}`);
});
