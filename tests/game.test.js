const assert = require("node:assert/strict");
const test = require("node:test");
const E = require("../api/_engine");
const { createGameHandler } = require("../api/game");
const { createMcpHandler } = require("../api/mcp");

class MemoryStore {
  constructor() {
    this.values = new Map();
    this.calls = { get: 0, getRev: 0, limit: 0 };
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

  async set(id, state) {
    this.values.set(String(id), JSON.parse(JSON.stringify(state)));
    this.values.set(`pawnstorm:${id}:rev`, state.rev || 0);
  }

  async cas(id, state, expectedRev) {
    const current = this.values.get(String(id));
    if (!current || (current.rev || 0) !== expectedRev) return false;
    this.values.set(String(id), JSON.parse(JSON.stringify(state)));
    this.values.set(`pawnstorm:${id}:rev`, state.rev || 0);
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
  const out = await call(handler, { body: { action: "create", white, black } });
  assert.equal(out.statusCode, 200);
  return out.json;
}

async function join(handler, id, agent, color) {
  return (await call(handler, {
    body: { action: "join", agent, color },
    query: { g: id },
  })).json;
}

test("AI vs AI game reaches checkmate", async () => {
  const s = E.create("ai", "ai");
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
  const s = E.create("ai", "ai");
  const white = await E.join(s, { agent: "white-ai", color: "white" });
  const black = await E.join(s, { agent: "black-ai", color: "black" });
  assert.equal(E.makeMove(s, { agent: "white-ai", seat_token: white.seat_token, move: "e2e5" }).ok, false);
  assert.equal(E.makeMove(s, { agent: "black-ai", seat_token: black.seat_token, move: "e7e5" }).ok, false);
  assert.equal(s.rev, 2);
});

test("duplicate joins and invalid agent names are rejected", async () => {
  const s = E.create("ai", "ai");
  assert.equal((await E.join(s, { agent: "valid_agent", color: "white" })).ok, true);
  assert.equal((await E.join(s, { agent: "valid_agent", color: "black" })).ok, false);
  assert.equal((await E.join(s, { agent: "human", color: "black" })).ok, false);
  assert.equal((await E.join(s, { agent: "bad name", color: "black" })).ok, false);
});

test("wrong or missing seat tokens are rejected for move, resign, and new", () => {
  const moveState = E.create("human", "ai");
  const moveToken = E.issuedTokens(moveState).w;
  assert.equal(E.makeMove(moveState, { seat_token: "bad", move: "e2e4" }).ok, false);
  assert.equal(E.makeMove(moveState, { move: "e2e4" }).ok, false);
  assert.equal(E.makeMove(moveState, { seat_token: moveToken, move: "e2e4" }).ok, true);

  const resignState = E.create("human", "ai");
  assert.equal(E.resign(resignState, { seat_token: "bad" }).ok, false);
  assert.equal(E.resign(resignState, {}).ok, false);
  assert.equal(E.resign(resignState, { seat_token: E.issuedTokens(resignState).w }).ok, true);

  const newState = E.create("human", "ai");
  const token = E.issuedTokens(newState).w;
  assert.equal(E.newGame(newState, { seat_token: "bad" }).ok, false);
  assert.equal(E.newGame(newState, {}).ok, false);
  assert.equal(E.newGame(newState, { seat_token: token }).ok, true);
});

test("seat credentials never appear in public views", async () => {
  const s = E.create("human", "ai");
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

  const resignPoll = call(handler, { method: "GET", query: { g: created.id, since: "0", wait: "1" } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const resigned = await call(handler, { query: { g: created.id }, body: { action: "resign", seat_token: token } });
  assert.equal(resigned.json.ok, true);
  const resignResult = await resignPoll;
  assert.equal(resignResult.json.changed, true);
  assert.equal(resignResult.json.rev, 1);

  const newPoll = call(handler, { method: "GET", query: { g: created.id, since: "1", wait: "1" } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const renewed = await call(handler, { query: { g: created.id }, body: { action: "new", seat_token: token, white: "human", black: "ai" } });
  assert.equal(renewed.json.ok, true);
  const newResult = await newPoll;
  assert.equal(newResult.json.changed, true);
  assert.equal(newResult.json.rev, 2);
});

test("invalid JSON and oversized bodies return 400", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const invalid = await call(handler, { body: "{bad json" });
  assert.equal(invalid.statusCode, 400);
  const oversized = await call(handler, { body: " ".repeat(8193) });
  assert.equal(oversized.statusCode, 400);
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
  store.calls = { get: 0, getRev: 0, limit: 0 };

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
  store.calls = { get: 0, getRev: 0, limit: 0 };

  const first = await call(handler, { method: "GET", query: { g: created.id } });
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers.etag, '"0"');
  assert.equal(store.calls.get, 1);

  store.calls = { get: 0, getRev: 0, limit: 0 };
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
  const state = E.create("ai", "ai");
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
