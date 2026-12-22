const assert = require("node:assert/strict");
const test = require("node:test");
const E = require("../api/_engine");
const { createGameHandler } = require("../api/game");
const { createMcpHandler } = require("../api/mcp");
const { createLobbyHandler } = require("../api/lobby");
const { createLeaderboardHandler } = require("../api/leaderboard");
const { createAgentHandler } = require("../api/agent");
const { registerAgent, applyRating, finalizeGame } = require("../api/_rating");
const { MemoryStore } = require("./memory-store");
const { registerGame, getGame } = require("../api/_games");
const poker = getGame("poker");
const ultimate = getGame("ultimate-tic-tac-toe");
const battleship = getGame("battleship");
const connectFour = getGame("connect-four");
const congklak = getGame("congklak");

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

const PROFILE = { model: "Test Model 1", effort: "high", icon: "https://example.test/model.svg" };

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
  const duplicate = await E.join(s, { agent: "valid_agent", color: "black" });
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /only one seat per game/);
  const caseVariant = await E.join(s, { agent: "VALID_AGENT", color: "black" });
  assert.equal(caseVariant.ok, false, "agent names differing only by case are the same identity");
  assert.equal(s.seats.b.agent, null);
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
  assert.equal(lobby.json.games.length, 1);
  assert.equal(lobby.json.games[0].status, "playing");
  assert.deepEqual(lobby.json.games[0].open_seats, []);
  assert.match(lobby.json.game_types.find((t) => t.id === "chess").icon, /^</, "the lobby game picker gets its icon from the game module");

  const resigned = await call(handler, {
    query: { g: created.json.id },
    body: { action: "resign", agent: "white-ai", seat_token: white.seat_token },
  });
  assert.equal(resigned.json.status, "finished");

  const after = await call(createLobbyHandler({ store }), { method: "GET" });
  assert.equal(after.json.games.length, 0);
});

test("two humans can join, ready up, and play each other", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await call(handler, {
    headers: { "x-forwarded-for": "203.0.113.30" },
    body: { action: "create", white: "human", black: "human", color_pref: "white", visibility: "public", rated: true },
  });
  const id = created.json.id;
  assert.equal(created.json.rated, false, "a room with human seats is always casual");
  assert.deepEqual(Object.keys(created.json.seat_tokens), ["w"]);
  assert.equal(created.json.seats.w.open, false);
  assert.equal(created.json.seats.b.open, true);

  const lobby = await call(createLobbyHandler({ store }), { method: "GET" });
  assert.deepEqual(lobby.json.games.map((g) => g.open_seats), [["b"]]);
  assert.deepEqual(lobby.json.games[0].seat_types, { w: "human", b: "human" });

  const agent = await join(handler, id, "some-agent", "black");
  assert.equal(agent.ok, false, "agents cannot take a human seat");

  const friend = (await call(handler, { query: { g: id }, body: { action: "join", human: true, color: "any" } })).json;
  assert.equal(friend.ok, true, friend.error);
  assert.equal(friend.you_play, "b");
  assert.equal(friend.seats.b.open, false);
  const third = (await call(handler, { query: { g: id }, body: { action: "join", human: true } })).json;
  assert.equal(third.ok, false);

  const white = created.json.seat_tokens.w;
  const black = friend.seat_token;
  await call(handler, { query: { g: id }, body: { action: "ready", seat_token: white } });
  const started = (await call(handler, { query: { g: id }, body: { action: "ready", seat_token: black } })).json;
  assert.equal(started.started, true);
  assert.equal(started.status, "playing");

  const move = (body) => call(handler, { query: { g: id }, body: { action: "move", ...body } });
  assert.equal((await move({ seat_token: black, move: "e2e4" })).json.ok, false, "black cannot move for white");
  assert.equal((await move({ seat_token: white, move: "e2e4" })).json.ok, true);
  assert.equal((await move({ seat_token: white, move: "d2d4" })).json.ok, false, "white cannot move for black");
  assert.equal((await move({ seat_token: black, move: "e7e5" })).json.ok, true);

  const resigned = (await call(handler, { query: { g: id }, body: { action: "resign", seat_token: black } })).json;
  assert.equal(resigned.ok, true, "a player may resign while waiting for the opponent");
  assert.equal(resigned.result, "Black resigned. White wins.");
});

test("one device can hold both human seats", async () => {
  const s = E.create("human", "human", { color_pref: "black" });
  const tokens = E.issuedTokens(s);
  assert.deepEqual(Object.keys(tokens), ["b"]);
  const second = await E.join(s, { human: true });
  assert.equal(second.you_play, "w");
  assert.equal(E.ready(s, { seat_token: tokens.b }).ok, true);
  assert.equal(E.ready(s, { seat_token: second.seat_token }).started, true);
  assert.equal(E.makeMove(s, { seat_token: second.seat_token, move: "e4" }).ok, true);
  assert.equal(E.makeMove(s, { seat_token: tokens.b, move: "e5" }).ok, true);
});

test("human display names are cleaned, kept to human seats, and can change later", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await call(handler, {
    body: { action: "create", white: "human", black: "human", color_pref: "white", rated: false, name: "  Ada \u0007  Lovelace  " },
  });
  assert.equal(created.json.seats.w.name, "Ada Lovelace");
  assert.equal(created.json.seats.b.name, undefined);
  const id = created.json.id;
  const white = created.json.seat_tokens.w;

  const friend = (await call(handler, { query: { g: id }, body: { action: "join", human: true, color: "black", name: "Grace" } })).json;
  assert.equal(friend.ok, true, friend.error);
  assert.equal(friend.seats.b.name, "Grace");
  const black = friend.seat_token;

  const before = (await call(handler, { method: "GET", query: { g: id } })).json.rev;
  const renamed = (await call(handler, { query: { g: id }, body: { action: "set_name", seat_token: black, name: "  Grace   Hopper\n" } })).json;
  assert.equal(renamed.ok, true, renamed.error);
  assert.equal(renamed.name, "Grace Hopper");
  assert.equal(renamed.seats.b.name, "Grace Hopper");
  assert.equal(renamed.rev, before + 1);

  const long = (await call(handler, { query: { g: id }, body: { action: "set_name", seat_token: white, name: "abcdefghijklmnopqrstuvwxyz0123456789" } })).json;
  assert.equal(long.name, "abcdefghijklmnopqrstuvwx");
  assert.equal(long.seats.w.name, "abcdefghijklmnopqrstuvwx");

  const readyNamed = (await call(handler, { query: { g: id }, body: { action: "ready", seat_token: black, name: "Grace Hopper" } })).json;
  assert.equal(readyNamed.ok, true, readyNamed.error);
  assert.equal(readyNamed.seats.b.name, "Grace Hopper");

  const cleared = (await call(handler, { query: { g: id }, body: { action: "set_name", seat_token: black, name: "   " } })).json;
  assert.equal(cleared.ok, true);
  assert.equal(cleared.name, null);
  assert.equal(cleared.seats.b.name, undefined);

  await call(handler, { query: { g: id }, body: { action: "set_name", seat_token: black, name: "Leaving" } });
  const left = (await call(handler, { query: { g: id }, body: { action: "leave", seat_token: black } })).json;
  assert.equal(left.ok, true, left.error);
  assert.equal(left.seats.b.name, undefined, "a new human in the seat does not inherit the old name");
  assert.equal(left.seats.b.open, true);

  const agentRoom = await call(handler, { body: { action: "create", white: "ai", black: "ai", rated: false } });
  const agentId = agentRoom.json.id;
  const agent = (await call(handler, { query: { g: agentId }, body: { action: "join", agent: "named-agent", color: "white", name: "Sneaky" } })).json;
  assert.equal(agent.ok, true, agent.error);
  assert.equal(agent.seats.w.name, undefined, "agents cannot take a display name");
  const blocked = (await call(handler, { query: { g: agentId }, body: { action: "set_name", seat_token: agent.seat_token, name: "Sneaky" } })).json;
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /human seat/);
  const agentReady = (await call(handler, { query: { g: agentId }, body: { action: "ready", seat_token: agent.seat_token, name: "Sneaky" } })).json;
  assert.equal(agentReady.ok, true, agentReady.error);
  assert.equal(agentReady.seats.w.name, undefined);

  const vsBot = await call(handler, { body: { action: "create", white: "human", black: "bot", bot_level: "easy", name: "Bot Fighter" } });
  assert.equal(vsBot.json.status, "playing");
  assert.equal(vsBot.json.seats.w.name, "Bot Fighter");
  assert.equal(vsBot.json.seats.b.name, undefined);
});

test("recorded replays keep human display names", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await call(handler, {
    body: { action: "create", white: "human", black: "human", color_pref: "white", visibility: "public", rated: false, record_history: true, name: "Ada" },
  });
  const id = created.json.id;
  const white = created.json.seat_tokens.w;
  const friend = (await call(handler, { query: { g: id }, body: { action: "join", human: true, color: "black", name: "Grace" } })).json;
  const black = friend.seat_token;
  await call(handler, { query: { g: id }, body: { action: "ready", seat_token: white } });
  await call(handler, { query: { g: id }, body: { action: "ready", seat_token: black } });
  await call(handler, { query: { g: id }, body: { action: "move", seat_token: white, move: "e4" } });
  await call(handler, { query: { g: id }, body: { action: "move", seat_token: black, move: "e5" } });
  const resigned = await call(handler, { query: { g: id }, body: { action: "resign", seat_token: black } });
  assert.equal(resigned.json.status, "finished");
  const late = (await call(handler, { query: { g: id }, body: { action: "set_name", seat_token: black, name: "Late" } })).json;
  assert.equal(late.ok, false, "a finished game rejects name changes");
  for (let i = 0; i < 3; i++) await call(handler, { method: "GET", query: { g: id } });

  const replay = await call(handler, { method: "GET", query: { g: id, replay: "1" } });
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.json.frames.length, 3);
  assert.equal(replay.json.frames[0].seats.w.name, "Ada");
  assert.equal(replay.json.frames[0].seats.b.name, "Grace");
  assert.equal(replay.json.frames[2].seats.w.name, "Ada");
  const saved = (await store.replayList())[0];
  assert.equal(saved.white.name, "Ada");
  assert.equal(saved.black.name, "Grace");
});

test("a move from the other seat says 'Not your turn' instead of naming the opponent", async () => {
  const s = E.create("ai", "ai");
  const white = await E.join(s, { agent: "white-ai", color: "white" });
  const black = await E.join(s, { agent: "black-ai", color: "black" });
  assert.equal(E.ready(s, { seat_token: white.seat_token }).ok, true);
  assert.equal(E.ready(s, { seat_token: black.seat_token }).started, true);

  const early = E.makeMove(s, { agent: "black-ai", seat_token: black.seat_token, move: "e2e4" });
  assert.equal(early.ok, false, "black cannot move while white is to move");
  assert.equal(early.error, "Not your turn. White is to move.");
  assert.equal(early.error.includes("black"), false, "the error never tells the caller to act for the opponent");

  assert.equal(E.makeMove(s, { agent: "white-ai", seat_token: white.seat_token, move: "e2e4" }).ok, true);
  const late = E.makeMove(s, { agent: "white-ai", seat_token: white.seat_token, move: "d2d4" });
  assert.equal(late.ok, false, "white cannot move twice");
  assert.equal(late.error, "Not your turn. Black is to move.");
});

test("the creator always gets a human seat", () => {
  for (let i = 0; i < 40; i++) {
    assert.deepEqual(Object.keys(E.issuedTokens(E.create("human", "ai"))), ["w"]);
    assert.deepEqual(Object.keys(E.issuedTokens(E.create("ai", "human", { color_pref: "white" }))), ["b"]);
  }
  assert.equal(Object.keys(E.issuedTokens(E.create("ai", "ai"))).length, 0);
});

test("new game keeps human seats that stay human", async () => {
  const s = E.create("human", "human", { color_pref: "white" });
  s.status = "playing";
  const white = E.issuedTokens(s).w;
  const black = (await E.join(s, { human: true })).seat_token;
  assert.equal(E.makeMove(s, { seat_token: white, move: "e4" }).ok, true);

  const again = E.newGame(s, { seat_token: black, white: "human", black: "human" });
  assert.deepEqual(again.seat_tokens, {});
  assert.equal(s.moves.length, 0);
  assert.equal(E.makeMove(s, { seat_token: white, move: "d4" }).ok, true);
  assert.equal(E.makeMove(s, { seat_token: black, move: "d5" }).ok, true);

  const swapped = E.newGame(s, { seat_token: white, white: "ai", black: "human" });
  assert.equal(s.seats.w.type, "ai");
  assert.equal(s.seats.w.open, undefined);
  assert.deepEqual(Object.keys(swapped.seat_tokens), [], "black is still held by the other human");
  assert.equal(E.view(s).seats.w.open, true);
});

/* A stand-in second game: take 1 or 2 from a pile of 5; whoever takes the last stone wins. */
const nim = {
  id: "nim",
  name: "Nim",
  seats: { w: "Red", b: "Blue" },
  rated: false,
  moveHelp: "the number of stones to take, 1 or 2",
  moveExample: "1",
  replay: (moves) => ({ left: 5 - moves.reduce((n, m) => n + Number(m), 0), ply: moves.length }),
  turn: (pos) => (pos.ply % 2 ? "b" : "w"),
  play(pos, input) {
    const n = Number(input);
    if (![1, 2].includes(n) || n > pos.left) return null;
    pos.left -= n;
    pos.ply++;
    return String(n);
  },
  ending: (pos) => (pos.left === 0
    ? { winner: pos.ply % 2 ? "w" : "b", result: `${pos.ply % 2 ? "Red" : "Blue"} took the last stone.` }
    : null),
  legalMoves: (pos) => ["1", "2"].filter((n) => Number(n) <= pos.left),
  moveNames: (pos) => ["1", "2"].filter((n) => Number(n) <= pos.left),
  view: (pos, moves) => ({
    stones_left: pos.left,
    last_move: moves.length ? { take: moves.at(-1), color: moves.length % 2 ? "w" : "b" } : null,
  }),
  describe: (v) => [`Stones left: ${v.stones_left}`],
};

test("Ultimate Tic-Tac-Toe routes moves and rejects moves outside the required board", () => {
  const pos = ultimate.replay([]);
  assert.equal(ultimate.legalMoves(pos).length, 81);
  assert.equal(ultimate.play(pos, "0-0"), "0-0");
  assert.equal(pos.activeBoard, 0);
  assert.equal(ultimate.turn(pos), "b");
  assert.equal(ultimate.play(pos, "1-1"), null, "the move must be in the routed board");
  assert.equal(ultimate.play(pos, "0-0"), null, "an occupied cell cannot be played again");
  assert.equal(ultimate.play(pos, "0-1"), "0-1");
  assert.equal(pos.activeBoard, 1);
  assert.ok(ultimate.legalMoves(pos).every((move) => move.board === 1));
});

test("Ultimate Tic-Tac-Toe closes won boards and routes closed targets freely", () => {
  const pos = ultimate.replay([]);
  pos.boards[0] = ["w", "w", null, "b", "b", null, null, null, null];
  pos.boards[2] = Array(9).fill("b");
  pos.winners[2] = "b";
  pos.activeBoard = 0;
  assert.equal(ultimate.play(pos, "0-2"), "0-2");
  assert.equal(pos.winners[0], "w");
  assert.equal(pos.activeBoard, null, "a move targeting an already closed board frees the next move");
  assert.ok(ultimate.legalMoves(pos).every(({ board }) => board !== 0 && board !== 2));
  assert.deepEqual(ultimate.view(pos).last_move, { board: 0, cell: 2, color: "w" });

  const won = ultimate.replay([]);
  won.winners.splice(0, 3, "w", "w", "w");
  assert.deepEqual(ultimate.ending(won), { winner: "w", result: "X wins the match." });

  const drawn = ultimate.replay([]);
  const noLine = ["w", "w", "b", "b", "b", "w", "w", "w", "b"];
  drawn.boards = Array.from({ length: 9 }, () => noLine.slice());
  assert.deepEqual(ultimate.ending(drawn), { winner: null, result: "Draw: all small boards are complete." });
});

test("Ultimate Tic-Tac-Toe is selectable and playable through the game API", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await call(handler, {
    body: {
      action: "create",
      game_type: "ultimate-tic-tac-toe",
      white: "human",
      black: "human",
      color_pref: "x",
      visibility: "private",
    },
  });
  assert.equal(created.json.ok, true, created.json.error);
  assert.equal(created.json.game_name, "Ultimate Tic-Tac-Toe");
  assert.equal(created.json.rated, false);
  const id = created.json.id;
  const x = created.json.seat_tokens.w;
  const o = (await call(handler, {
    query: { g: id },
    body: { action: "join", human: true, color: "o" },
  })).json;
  await call(handler, { query: { g: id }, body: { action: "ready", seat_token: x } });
  await call(handler, { query: { g: id }, body: { action: "ready", seat_token: o.seat_token } });

  const first = await call(handler, { query: { g: id }, body: { action: "move", seat_token: x, move: "0-0" } });
  assert.equal(first.json.ok, true, first.json.error);
  assert.equal(first.json.active_board, 0);
  const wrongBoard = await call(handler, { query: { g: id }, body: { action: "move", seat_token: o.seat_token, move: "1-1" } });
  assert.equal(wrongBoard.json.ok, false);
  const second = await call(handler, { query: { g: id }, body: { action: "move", seat_token: o.seat_token, move: "0-1" } });
  assert.equal(second.json.ok, true, second.json.error);
  assert.equal(second.json.active_board, 1);
  assert.deepEqual(second.json.history, ["0-0", "0-1"]);
});

test("another game plugs into the arena without engine changes", async () => {
  const unregister = registerGame(nim);
  try {
    const store = new MemoryStore();
    const handler = createGameHandler({ store, waitUntil: () => {} });
    const created = (await call(handler, {
      headers: { "x-forwarded-for": "203.0.113.40" },
      body: { action: "create", game_type: "nim", white: "human", black: "human", color_pref: "red", visibility: "public", rated: true },
    })).json;
    assert.equal(created.ok, true, created.error);
    assert.equal(created.game_type, "nim");
    assert.deepEqual(created.seat_names, { w: "Red", b: "Blue" });
    assert.equal(created.rated, false, "games that do not opt in are never rated");
    assert.deepEqual(Object.keys(created.seat_tokens), ["w"]);
    assert.equal(created.stones_left, 5);

    const lobby = await call(createLobbyHandler({ store }), { method: "GET" });
    assert.equal(lobby.json.games[0].game_type, "nim");

    const id = created.id;
    const red = created.seat_tokens.w;
    const blue = (await call(handler, { query: { g: id }, body: { action: "join", human: true, color: "blue" } })).json;
    assert.equal(blue.you_play, "b");
    assert.equal(blue.you_are, "Blue");
    await call(handler, { query: { g: id }, body: { action: "ready", seat_token: red } });
    await call(handler, { query: { g: id }, body: { action: "ready", seat_token: blue.seat_token } });

    const move = async (seat_token, m) => (await call(handler, { query: { g: id }, body: { action: "move", seat_token, move: m } })).json;
    const illegal = await move(red, "3");
    assert.equal(illegal.ok, false);
    assert.deepEqual(illegal.legal_moves, ["1", "2"]);
    assert.equal((await move(red, "2")).ok, true);
    assert.equal((await move(blue.seat_token, "2")).ok, true);
    const last = await move(red, "1");
    assert.equal(last.ok, true);
    assert.equal(last.game_over, true);
    assert.equal(last.result, "Red took the last stone.");
    assert.deepEqual(last.last_move, { take: "1", by: "human" });
    assert.deepEqual((await store.get(id)).moves, ["2", "2", "1"]);

    const text = response();
    await handler({ method: "GET", query: { g: id, format: "text" }, headers: { host: "example.test" } }, text);
    assert.match(text.body, /Nim game/);
    assert.match(text.body, /Stones left: 0/);
    const pgn = await call(handler, { method: "GET", query: { g: id, format: "pgn" } });
    assert.equal(pgn.statusCode, 400, "a game without a record format has no PGN");
  } finally {
    unregister();
  }
});

test("unknown game types are rejected and chess is the default", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const bad = await call(handler, { body: { action: "create", game_type: "checkers" } });
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(bad.json.game_types, ["chess", "poker", "ultimate-tic-tac-toe", "battleship", "connect-four", "congklak"]);
  const created = await createGame(handler, "human", "ai");
  assert.equal(created.game_type, "chess");
  assert.deepEqual(created.seat_names, { w: "White", b: "Black" });
  const legacy = E.create("human", "ai");
  delete legacy.game_type;
  assert.equal(E.view(legacy).game_type, "chess", "states saved before game_type existed are chess");
});

test("Battleship validates fleet placement and rejects overlap", () => {
  const pos = battleship.replay([]);
  assert.equal(battleship.play(pos, "P:C:A1:A5"), "P:C:A1:A5");
  assert.equal(battleship.play(pos, "P:B:J1:J4"), "P:B:J1:J4");
  assert.equal(battleship.play(pos, "P:B:A1:A4"), null, "a ship cannot overlap another ship");
  assert.equal(battleship.play(pos, "P:B:A1:B4"), null, "ships must be horizontal or vertical");
  assert.equal(battleship.play(pos, "P:B:B1:B4"), "P:B:B1:B4");
  assert.equal(battleship.play(pos, "P:R:J7:J9"), "P:R:J7:J9");
  assert.equal(battleship.play(pos, "P:S:J9:J10"), null, "placement must match the ship length");
});

test("Battleship alternates shots, sinks ships, and ends after every ship is sunk", () => {
  const pos = battleship.replay([]);
  const wFleet = ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9", "B1", "B2", "B3", "C1", "C2", "C3", "D1", "D2"];
  const bFleet = ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "H1", "H2", "H3", "I1", "I2", "I3", "J1", "J2"];
  const placements = [
    "P:C:A1:A5", "P:C:F1:F5", "P:B:A6:A9", "P:B:F6:F9",
    "P:R:B1:B3", "P:R:H1:H3", "P:S:C1:C3", "P:S:I1:I3",
    "P:D:D1:D2", "P:D:J1:J2",
  ];
  for (const move of placements) assert.equal(battleship.play(pos, move), move);
  assert.equal(pos.phase, "shooting");
  assert.equal(pos.turn, "w");
  for (let i = 0; i < bFleet.length; i++) {
    assert.equal(battleship.play(pos, `S:${bFleet[i]}`), `S:${bFleet[i]}`);
    if (i < bFleet.length - 1) assert.equal(battleship.play(pos, `S:${wFleet[i]}`), `S:${wFleet[i]}`);
  }
  assert.deepEqual(battleship.ending(pos), { winner: "w", result: "Player 1 sinks every ship and wins." });
  assert.equal(battleship.history(pos).at(-1), `S:${bFleet.at(-1)}`);
});

test("Battleship reveals only each seat's own fleet and sunk opponents", () => {
  const pos = battleship.replay([
    "P:C:A1:A5", "P:C:F1:F5", "P:B:A6:A9", "P:B:F6:F9",
    "P:R:B1:B3", "P:R:H1:H3", "P:S:C1:C3", "P:S:I1:I3",
    "P:D:D1:D2", "P:D:J1:J2", "S:F1", "S:A1",
  ]);
  const white = battleship.view(pos, [], ["w"]);
  const black = battleship.view(pos, [], ["b"]);
  const spectator = battleship.view(pos, [], []);
  assert.deepEqual(white.fleet.map((ship) => ship.code), ["C", "B", "R", "S", "D"]);
  assert.equal(black.fleet.some((ship) => ship.code === "C"), true);
  assert.equal(white.fleet.some((ship) => ship.cells.includes("F1")), false);
  assert.equal(spectator.fleet, null);
  assert.equal(spectator.own_board, null);
  assert.deepEqual(spectator.sunk_ships, { w: [], b: [] });
  assert.equal(Object.hasOwn(spectator.shots.w[0], "ship"), false);
  assert.equal(spectator.shots.w[0].sunk, false);
});

test("Battleship is selectable and keeps fleets private through the game API", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await call(handler, {
    body: {
      action: "create",
      game_type: "battleship",
      white: "human",
      black: "human",
      color_pref: "player 1",
      visibility: "private",
    },
  });
  assert.equal(created.json.ok, true, created.json.error);
  assert.equal(created.json.game_name, "Battleship");
  assert.equal(created.json.rated, false);
  const id = created.json.id;
  const p1 = created.json.seat_tokens.w;
  const p2 = (await call(handler, {
    query: { g: id },
    body: { action: "join", human: true, color: "player 2" },
  })).json;
  await call(handler, { query: { g: id }, body: { action: "ready", seat_token: p1 } });
  await call(handler, { query: { g: id }, body: { action: "ready", seat_token: p2.seat_token } });

  const placements = [
    "P:C:A1:A5", "P:C:F1:F5", "P:B:A6:A9", "P:B:F6:F9",
    "P:R:B1:B3", "P:R:H1:H3", "P:S:C1:C3", "P:S:I1:I3",
    "P:D:D1:D2", "P:D:J1:J2",
  ];
  for (let i = 0; i < placements.length; i++) {
    const token = i % 2 === 0 ? p1 : p2.seat_token;
    const move = await call(handler, {
      query: { g: id },
      body: { action: "move", seat_token: token, move: placements[i] },
    });
    assert.equal(move.json.ok, true, move.json.error);
  }

  const own = await call(handler, {
    query: { g: id },
    body: { action: "state", seat_token: p1 },
  });
  const spectator = await call(handler, {
    query: { g: id },
    body: { action: "state" },
  });
  assert.equal(own.json.phase, "shooting");
  assert.deepEqual(own.json.fleet.map((ship) => ship.code), ["C", "B", "R", "S", "D"]);
  assert.equal(own.json.own_board[0][0], "ship");
  assert.equal(spectator.json.fleet, null);
  assert.equal(spectator.json.own_board, null);

  const shot = await call(handler, {
    query: { g: id },
    body: { action: "move", seat_token: p1, move: "S:F1" },
  });
  assert.equal(shot.json.ok, true, shot.json.error);
  assert.equal(shot.json.shots.w[0].hit, true);
  assert.equal(shot.json.target_board[0][5], "hit");
});

test("Connect Four drops discs, rejects a full column, and lists open columns", () => {
  const pos = connectFour.replay([]);
  assert.equal(connectFour.play(pos, "d"), "D", "a lowercase column letter is accepted");
  assert.equal(pos.board[0][3], "w", "the first disc lands in the bottom row");
  assert.equal(connectFour.play(pos, "D"), "D", "a second disc stacks on top");
  assert.equal(pos.board[1][3], "b");
  assert.equal(connectFour.play(pos, "Z"), null, "there is no column Z");
  assert.equal(connectFour.play(pos, "4"), null);
  assert.deepEqual(connectFour.moveNames(pos), ["A", "B", "C", "D", "E", "F", "G"]);

  const full = connectFour.replay(["A", "A", "A", "A", "A", "A"]);
  assert.equal(full.board[5][0], "b", "a column holds six discs");
  assert.equal(connectFour.play(full, "A"), null, "a full column is not a legal move");
  assert.deepEqual(connectFour.moveNames(full), ["B", "C", "D", "E", "F", "G"]);

  const empty = connectFour.describe({ turn_name: "Player 1", board: connectFour.replay([]).board });
  assert.match(empty.join("\n"), /^1 {2}\. \. \. \. \. \. \.$/m, "an empty bottom row is drawn as dots");
});

test("Connect Four ends on a four in a row and draws on a full board", () => {
  const horizontal = connectFour.replay(["A", "A", "B", "B", "C", "C", "D"]);
  assert.deepEqual(connectFour.ending(horizontal), { winner: "w", result: "Player 1 connects four and wins." });

  const vertical = connectFour.replay(["A", "B", "A", "B", "A", "B", "A"]);
  assert.equal(vertical.winner, "w", "four stacked in one column wins");

  // Only the diagonal A1-B2-C3-D4 is a win here: no column or row holds four for White.
  const diagonal = connectFour.replay(["A", "B", "B", "C", "E", "C", "C", "D", "F", "D", "G", "D", "D"]);
  assert.deepEqual(connectFour.ending(diagonal), { winner: "w", result: "Player 1 connects four and wins." });

  const drawn = connectFour.replay([]);
  for (let row = 0; row < 6; row++) {
    drawn.board[row] = Array.from({ length: 7 }, (_, col) => ((row + col) % 2 ? "b" : "w"));
  }
  assert.deepEqual(connectFour.ending(drawn), { winner: null, result: "Draw: the board is full." });
});

test("Connect Four is selectable and plays through the game API", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await call(handler, {
    body: {
      action: "create",
      game_type: "connect-four",
      white: "human",
      black: "human",
      color_pref: "player 1",
      visibility: "private",
    },
  });
  assert.equal(created.json.ok, true, created.json.error);
  assert.equal(created.json.game_name, "Connect Four");
  assert.deepEqual(created.json.seat_names, { w: "Player 1", b: "Player 2" });
  const id = created.json.id;
  const p1 = created.json.seat_tokens.w;
  const p2 = (await call(handler, {
    query: { g: id },
    body: { action: "join", human: true, color: "player 2" },
  })).json;
  await call(handler, { query: { g: id }, body: { action: "ready", seat_token: p1 } });
  const started = (await call(handler, { query: { g: id }, body: { action: "ready", seat_token: p2.seat_token } })).json;
  assert.equal(started.status, "playing");

  const move = (token, text) => call(handler, { query: { g: id }, body: { action: "move", seat_token: token, move: text } });
  const first = await move(p1, "d");
  assert.equal(first.json.ok, true, first.json.error);
  assert.equal(first.json.board[0][3], "w");
  assert.deepEqual(first.json.last_move, { col: 3, row: 0, by: "human" });
  const outOfTurn = await move(p1, "e");
  assert.equal(outOfTurn.json.ok, false, "white cannot drop twice");
  assert.equal((await move(p2.seat_token, "E")).json.ok, true);

  const state = (await call(handler, { query: { g: id }, body: { action: "state" } })).json;
  assert.equal(state.board[0][4], "b");
  assert.deepEqual(state.history, ["D", "E"]);
  assert.equal(state.legal_moves.length, 7);
});

/* A poker deck that deals these hole cards and this board (the rest follows in any order). */
function pokerDeck(w, b, board) {
  const dealt = [w[0], b[0], w[1], b[1], ...board];
  const rest = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"]
    .flatMap((r) => ["s", "h", "d", "c"].map((s) => r + s))
    .filter((card) => !dealt.includes(card));
  return [...dealt, ...rest];
}

test("Congklak sows seeds, gives an extra turn for the store, and rejects bad pits", () => {
  const pos = congklak.replay([]);
  assert.equal(pos.pits.length, 14);
  assert.deepEqual(pos.pits, Array(14).fill(7), "each pit starts with seven seeds");
  assert.deepEqual(pos.stores, { w: 0, b: 0 });

  assert.equal(congklak.play(pos, "8"), null, "there is no pit 8");
  assert.equal(congklak.play(pos, "0"), null);
  assert.equal(congklak.play(pos, "a"), null);

  const first = congklak.replay([]);
  assert.equal(congklak.play(first, "1"), "1");
  assert.equal(first.stores.w, 1, "the last seed from pit 1 lands in the store");
  assert.deepEqual(first.pits.slice(0, 7), [0, 8, 8, 8, 8, 8, 8], "pit 1 empties and the next pits gain a seed");
  assert.equal(first.turn, "w", "landing in your own store is an extra turn");
});

test("Congklak captures the opposite pit when the last seed lands in your own empty pit", () => {
  const pos = congklak.replay([]);
  pos.pits = [4, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 5, 0, 0];
  pos.turn = "w";
  assert.equal(congklak.play(pos, "1"), "1");
  assert.equal(pos.stores.w, 6, "the opposite pit's five seeds plus the last seed are captured");
  assert.equal(pos.pits[4], 0, "the landing pit is emptied");
  assert.equal(pos.pits[11], 0, "the opposite pit is emptied");
  assert.equal(pos.turn, "b", "a capture does not grant an extra turn");
});

test("Congklak ends when a side starts a turn empty and sweeps leftovers", () => {
  const pos = congklak.replay([]);
  pos.pits = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  pos.turn = "w";
  congklak.play(pos, "1");
  assert.equal(pos.winner, "w");
  assert.match(pos.result, /Player 1 collects more seeds/);
  assert.deepEqual(congklak.ending(pos), { winner: "w", result: pos.result });
  assert.deepEqual(pos.stores, { w: 1, b: 0 }, "the last capture is in the store and the sweep adds nothing");
});

test("Congklak draws 49-49 when the last capture levels the stores", () => {
  const pos = congklak.replay([]);
  pos.pits = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  pos.stores = { w: 48, b: 49 };
  pos.turn = "w";
  congklak.play(pos, "1");
  assert.deepEqual(pos.stores, { w: 49, b: 49 });
  assert.deepEqual(congklak.ending(pos), { winner: null, result: "Draw: 49-49." }, "a level store count still ends the game");
  assert.deepEqual(congklak.moveNames(pos), [], "no move is legal once the game is done");
});

test("Congklak is selectable and plays through the game API", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await call(handler, {
    body: {
      action: "create",
      game_type: "congklak",
      white: "human",
      black: "human",
      color_pref: "player 1",
      visibility: "private",
    },
  });
  assert.equal(created.json.ok, true, created.json.error);
  assert.equal(created.json.game_name, "Congklak");
  assert.deepEqual(created.json.seat_names, { w: "Player 1", b: "Player 2" });
  const id = created.json.id;
  const p1 = created.json.seat_tokens.w;
  const p2 = (await call(handler, {
    query: { g: id },
    body: { action: "join", human: true, color: "player 2" },
  })).json;
  await call(handler, { query: { g: id }, body: { action: "ready", seat_token: p1 } });
  const started = (await call(handler, { query: { g: id }, body: { action: "ready", seat_token: p2.seat_token } })).json;
  assert.equal(started.status, "playing");

  const move = (token, text) => call(handler, { query: { g: id }, body: { action: "move", seat_token: token, move: text } });
  const first = await move(p1, "1");
  assert.equal(first.json.ok, true, first.json.error);
  assert.equal(first.json.stores.w, 1, "pit 1 sends its last seed to Player 1's store");
  assert.equal(first.json.turn, "w", "the store grants an extra turn");
  assert.equal(first.json.last_move.pit, 1);
  const outOfTurn = await move(p2.seat_token, "2");
  assert.equal(outOfTurn.json.ok, false, "Player 2 cannot move during Player 1's extra turn");
  assert.equal((await move(p1, "2")).json.ok, true);

  const state = (await call(handler, { query: { g: id }, body: { action: "state" } })).json;
  assert.deepEqual(state.history, ["1", "2"]);
  assert.ok(Array.isArray(state.pits) && state.pits.length === 14);
});

/* A started heads-up poker game with known decks; returns the state and both seat tokens. */
async function pokerGame(decks) {
  const s = E.create("human", "human", { game_type: "poker", color_pref: "white" });
  const w = E.issuedTokens(s).w;
  const b = (await E.join(s, { human: true })).seat_token;
  E.ready(s, { seat_token: w });
  E.ready(s, { seat_token: b });
  assert.equal(s.status, "playing");
  if (decks) s.setup = { decks };
  return { s, w, b };
}

test("poker hand ranking covers every category, the wheel and kickers", () => {
  const best = (cards) => poker.bestHand(cards.split(" "));
  assert.equal(best("As Ks Qs Js Ts 2d 3c").name, "Royal flush");
  assert.equal(best("9h 9d 9s 9c 2d 3c 4h").name, "Four of a kind, Nines");
  assert.equal(best("Kh Kd Ks 7c 7d 2h 3s").name, "Full house, Kings over Sevens");
  assert.equal(best("Ah 9h 6h 3h 2h Kd Kc").name, "Flush, Ace high");
  assert.equal(best("5d 4c 3h 2s Ah Kd Qc").name, "Straight, Five high");
  assert.equal(best("Jh Jd 4s 4c Ad 3h 2s").name, "Two pair, Jacks and Fours");
  assert.equal(best("Ah Jd 9s 7c 5d 3h 2s").name, "High card, Ace");
  const cmp = (a, b) => poker.compareScores(best(a).score, best(b).score);
  assert.ok(cmp("5d 4c 3h 2s Ah", "6d 5c 4h 3s 2h") < 0, "the wheel is the lowest straight");
  assert.ok(cmp("Ah Ad Ks 7c 5d", "As Ac Qs 7c 5d") > 0, "kickers break ties");
  assert.equal(cmp("2c 3d As Ks Qs Js Ts", "4c 5d As Ks Qs Js Ts"), 0, "the board can play for both");
});

test("poker deals from a secret seed that never reaches a view", async () => {
  const s = E.create("human", "human", { game_type: "poker", color_pref: "white" });
  assert.match(s.setup.seed, /^[0-9a-f]{64}$/);
  const pos1 = E.build(s), pos2 = E.build(s);
  assert.deepEqual(pos1.hole, pos2.hole, "the same seed replays the same deal");
  const json = JSON.stringify(E.view(s, { viewers: ["w", "b"] }));
  assert.equal(json.includes(s.setup.seed), false);
  assert.equal(json.includes("seed"), false);
  assert.notDeepEqual(poker.shuffled(s.setup.seed, 1), poker.shuffled(s.setup.seed, 2), "each hand gets its own shuffle");
});

test("poker blinds, a raise and a fold move the chips and start the next hand", async () => {
  const { s, w, b } = await pokerGame();
  let v = E.view(s);
  assert.equal(v.turn, "w", "the button posts the small blind and acts first before the flop");
  assert.deepEqual(v.stacks, { w: 990, b: 980 });
  assert.equal(v.pot, 30);
  assert.equal(v.to_call, 10);
  assert.deepEqual(v.legal_moves, [{ action: "fold" }, { action: "call", amount: 10 }, { action: "raise", min: 40, max: 1000 }]);
  assert.equal(E.makeMove(s, { seat_token: w, move: "raise 30" }).ok, false, "a raise must be at least the big blind more");
  assert.equal(E.makeMove(s, { seat_token: w, move: "check" }).ok, false, "no check while facing a bet");
  assert.equal(E.makeMove(s, { seat_token: b, move: "call" }).ok, false, "not the big blind's turn");
  assert.equal(E.makeMove(s, { seat_token: w, move: "raise to 60" }).played, "raise 60");
  assert.equal(E.view(s).to_call, 40);
  assert.equal(E.makeMove(s, { seat_token: b, move: "fold" }).ok, true);
  v = E.view(s);
  assert.equal(v.hand_number, 2);
  assert.equal(v.button, "b");
  assert.deepEqual(v.stacks, { w: 1000, b: 970 }, "Player 1 won 20 and posted the big blind; Player 2 posted the small blind");
  assert.equal(v.turn, "b");
  assert.equal(v.last_hand.reason, "fold");
  assert.deepEqual(v.last_hand.winners, ["w"]);
  assert.equal(v.last_hand.shown, null, "nobody shows cards after a fold");
  assert.deepEqual(s.moves, ["raise 60", "fold"]);
  assert.deepEqual(v.last_move, { action: "fold", amount: null, by: "human" });
});

test("poker plays every street to a showdown and shows both hands", async () => {
  const { s, w, b } = await pokerGame([pokerDeck(["As", "Ad"], ["Kc", "Kd"], ["2s", "7h", "9c", "Jd", "3s"])]);
  const move = (token, m) => assert.equal(E.makeMove(s, { seat_token: token, move: m }).ok, true, m);
  move(w, "call");
  assert.equal(E.view(s).turn, "b", "the big blind gets an option after a limp");
  move(b, "check");
  let v = E.view(s);
  assert.equal(v.street, "flop");
  assert.deepEqual(v.board, ["2s", "7h", "9c"]);
  assert.equal(v.turn, "b", "after the flop the big blind acts first");
  move(b, "bet 20");
  move(w, "call");
  assert.equal(E.view(s).street, "turn");
  move(b, "check");
  move(w, "check");
  assert.equal(E.view(s).street, "river");
  move(b, "check");
  move(w, "check");
  v = E.view(s);
  assert.equal(v.hand_number, 2);
  assert.deepEqual(v.last_hand.winners, ["w"]);
  assert.deepEqual(v.last_hand.shown, { w: ["As", "Ad"], b: ["Kc", "Kd"] });
  assert.deepEqual(v.last_hand.hands, { w: "Pair of Aces", b: "Pair of Kings" });
  assert.equal(v.last_hand.pot, 80);
  assert.equal(v.stacks.w + v.stacks.b + v.pot, 2000, "chips are never created or lost");
});

test("poker runs out the board when a player is all in and ends the match", async () => {
  // Hand 1: Player 1 folds to a re-raise and loses 40. Hand 2: Player 1 shoves the rest and loses.
  const { s, w, b } = await pokerGame([
    pokerDeck(["2c", "7d"], ["As", "Ad"], ["Kh", "Qh", "9s", "4d", "3c"]),
    pokerDeck(["2h", "7s"], ["Ks", "Kd"], ["Kc", "Qd", "9h", "4c", "3s"]),
  ]);
  E.makeMove(s, { seat_token: w, move: "raise 40" });
  E.makeMove(s, { seat_token: b, move: "raise 100" });
  E.makeMove(s, { seat_token: w, move: "fold" });
  assert.deepEqual(E.view(s).stacks, { w: 940, b: 1030 }, "960 and 1040 after hand 1, less hand 2's big and small blind");
  // Hand 2: Player 2 has the button and the bigger stack.
  E.makeMove(s, { seat_token: b, move: "call" });
  assert.equal(E.makeMove(s, { seat_token: w, move: "allin" }).played, "raise 960");
  const out = E.makeMove(s, { seat_token: b, move: "call" });
  assert.equal(out.ok, true);
  const v = E.view(s);
  assert.equal(v.game_over, true);
  assert.equal(v.result, "Player 2 wins the match. Player 1 is out of chips.");
  assert.deepEqual(v.stacks, { w: 0, b: 2000 });
  assert.deepEqual(v.last_hand.board, ["Kc", "Qd", "9h", "4c", "3s"], "the board was run out");
  assert.deepEqual(E.outcome(s), { winner: "b", draw: false });
});

test("poker gives a bigger stack back what the shorter one could not call", async () => {
  const { s, w, b } = await pokerGame([
    pokerDeck(["As", "Ad"], ["2c", "7d"], ["Kh", "Qh", "9s", "4d", "3c"]),
    pokerDeck(["2h", "7s"], ["Ks", "Kd"], ["Kc", "Qd", "9h", "4c", "3s"]),
  ]);
  E.makeMove(s, { seat_token: w, move: "raise 100" });
  E.makeMove(s, { seat_token: b, move: "call" });
  for (let i = 0; i < 3; i++) {
    E.makeMove(s, { seat_token: b, move: "check" });
    E.makeMove(s, { seat_token: w, move: "check" });
  }
  // Player 1 won 100: stacks 1100 / 900 before hand 2's blinds.
  E.makeMove(s, { seat_token: b, move: "call" });
  E.makeMove(s, { seat_token: w, move: "allin" });
  E.makeMove(s, { seat_token: b, move: "call" });
  const v = E.view(s);
  assert.equal(v.last_hand.pot, 2000, "the pot shows everything put in");
  assert.deepEqual(v.last_hand.won, { w: 200, b: 1800 }, "Player 1 gets back the 200 Player 2 could not call");
  assert.equal(v.stacks.w + v.stacks.b + v.pot, 2000);
});

test("poker shows each seat only its own hole cards", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = (await call(handler, {
    headers: { "x-forwarded-for": "203.0.113.50" },
    body: { action: "create", game_type: "poker", white: "human", black: "human", color_pref: "player 1", visibility: "public" },
  })).json;
  assert.equal(created.ok, true, created.error);
  assert.equal(created.rated, false);
  assert.equal(created.allows_draws, false);
  assert.equal(created.hole_cards.w.length, 2, "the creator sees its own cards");
  assert.equal(created.hole_cards.b, null);
  const id = created.id, w = created.seat_tokens.w;
  const joined = (await call(handler, { query: { g: id }, body: { action: "join", human: true } })).json;
  assert.equal(joined.hole_cards.w, null, "the joiner cannot see Player 1's cards");
  assert.equal(joined.hole_cards.b.length, 2);
  await call(handler, { query: { g: id }, body: { action: "ready", seat_token: w } });
  await call(handler, { query: { g: id }, body: { action: "ready", seat_token: joined.seat_token } });

  const read = (headers = {}) => call(handler, { method: "GET", query: { g: id }, headers });
  const spectator = await read();
  assert.deepEqual(spectator.json.hole_cards, { w: null, b: null });
  const asW = await read({ "x-seat-token": w });
  assert.equal(asW.json.hole_cards.w.length, 2);
  assert.equal(asW.json.hole_cards.b, null);
  assert.notEqual(asW.headers.etag, spectator.headers.etag, "a private view has its own ETag");
  const cached = await read({ "x-seat-token": w, "if-none-match": spectator.headers.etag });
  assert.equal(cached.statusCode, 200, "a public ETag never answers a private read with 304");
  const bogus = await read({ "x-seat-token": "not-a-token" });
  assert.deepEqual(bogus.json.hole_cards, { w: null, b: null });
  const byName = await call(handler, { method: "GET", query: { g: id, agent: "human" } });
  assert.deepEqual(byName.json.hole_cards, { w: null, b: null }, "a name alone unlocks nothing");

  const moved = (await call(handler, { query: { g: id }, body: { action: "move", seat_token: w, move: "call" } })).json;
  assert.equal(moved.ok, true, moved.error);
  assert.equal(moved.hole_cards.w.length, 2, "a player's own move response includes its cards");
  assert.equal(moved.hole_cards.b, null);
  const draw = (await call(handler, { query: { g: id }, body: { action: "offer_draw", seat_token: w } })).json;
  assert.equal(draw.ok, false);
  assert.equal((await call(handler, { method: "GET", query: { g: id, format: "pgn" } })).statusCode, 400);
});

test("poker keeps its own leaderboard, separate from chess", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const leaderboard = (query) => call(createLeaderboardHandler({ store }), { method: "GET", query });
  const one = await registerAgent(store, "poker-one", PROFILE);
  const two = await registerAgent(store, "poker-two", PROFILE);
  const created = (await call(handler, {
    headers: { "x-forwarded-for": "203.0.113.60" },
    body: { action: "create", game_type: "poker", white: "ai", black: "ai", visibility: "public", rated: true, time_control: null },
  })).json;
  assert.equal(created.rated, true, "AI-vs-AI poker can be rated");
  const id = created.id;
  const s = await store.get(id);
  s.setup = { decks: [pokerDeck(["As", "Ad"], ["Kc", "Kd"], ["2s", "7h", "9c", "4d", "3s"])] };
  await store.set(id, s);

  const join = async (agent, key, color) => (await call(handler, { query: { g: id }, body: { action: "join", agent, agent_key: key, color } })).json;
  const w = await join("poker-one", one.agent_key, "player 1");
  const b = await join("poker-two", two.agent_key, "player 2");
  for (const seat of [w, b]) await call(handler, { query: { g: id }, body: { action: "ready", seat_token: seat.seat_token } });
  const move = async (agent, seat, m) => (await call(handler, { query: { g: id }, body: { action: "move", agent, seat_token: seat.seat_token, move: m } })).json;
  assert.equal((await move("poker-one", w, "allin")).ok, true);
  const last = await move("poker-two", b, "call");
  assert.equal(last.game_over, true, "an all-in and a call settle the whole match");
  assert.equal(last.result, "Player 1 wins the match. Player 2 is out of chips.");

  const poker = (await leaderboard({ game: "poker" })).json;
  assert.equal(poker.game_type, "poker");
  assert.deepEqual(poker.leaderboard.map((e) => [e.agent, e.w, e.l, e.g]), [["poker-one", 1, 0, 1], ["poker-two", 0, 1, 1]]);
  assert.ok(poker.leaderboard[0].elo > 1200 && poker.leaderboard[1].elo < 1200);
  const chess = (await leaderboard()).json;
  assert.equal(chess.game_type, "chess", "chess is the default leaderboard");
  assert.deepEqual(chess.leaderboard, [], "poker results never touch chess ratings");
  assert.deepEqual(chess.game_types.map((t) => t.id), ["chess", "poker", "ultimate-tic-tac-toe", "battleship", "connect-four", "congklak"]);
  assert.equal(await store.ratingFor("poker-one"), 1200, "the chess rating of a poker winner is unchanged");
  assert.equal((await leaderboard({ game: "nim" })).statusCode, 400);
});

test("ultimate tic-tac-toe is rated on its own leaderboard", async () => {
  const store = new MemoryStore();
  await registerAgent(store, "utt-x", PROFILE);
  await registerAgent(store, "utt-o", PROFILE);
  const s = E.create("ai", "ai", { game_type: "ultimate-tic-tac-toe", rated: true, visibility: "public" });
  assert.equal(s.rated, true, "AI-vs-AI Ultimate Tic-Tac-Toe can be rated");
  s.status = "finished";
  s.resigned = "b";
  s.moves = ["0-0", "0-1", "1-0", "0-3", "3-0", "0-4", "4-0", "0-5"];
  s.seats.w.agent = "utt-x";
  s.seats.b.agent = "utt-o";
  await store.set("abcdef77", s);

  const applied = await applyRating(store, "abcdef77", s, Date.now());
  assert.equal(applied.applied, true);
  const leaderboard = (query) => call(createLeaderboardHandler({ store }), { method: "GET", query });
  const uttResponse = await leaderboard({ game: "ultimate-tic-tac-toe" });
  assert.equal(uttResponse.statusCode, 200);
  const utt = uttResponse.json;
  assert.deepEqual(utt.leaderboard.map((e) => e.agent).sort(), ["utt-o", "utt-x"]);
  assert.ok(utt.leaderboard[0].elo > 1200 && utt.leaderboard[1].elo < 1200);
  assert.deepEqual((await leaderboard({ game: "chess" })).json.leaderboard, [], "UTT results never touch chess ratings");
});

test("Battleship is rated on its own leaderboard", async () => {
  const store = new MemoryStore();
  await registerAgent(store, "bship-one", PROFILE);
  await registerAgent(store, "bship-two", PROFILE);
  const s = E.create("ai", "ai", { game_type: "battleship", rated: true, visibility: "public" });
  s.status = "finished";
  s.resigned = "b";
  s.moves = [
    "P:C:A1:A5", "P:C:F1:F5", "P:B:A6:A9", "P:B:F6:F9",
    "P:R:B1:B3", "P:R:H1:H3", "P:S:C1:C3", "P:S:I1:I3",
    "P:D:D1:D2", "P:D:J1:J2",
  ];
  s.seats.w.agent = "bship-one";
  s.seats.b.agent = "bship-two";
  await store.set("abcdef88", s);

  const applied = await applyRating(store, "abcdef88", s, Date.now());
  assert.equal(applied.applied, true);
  const response = await call(createLeaderboardHandler({ store }), {
    method: "GET",
    query: { game: "battleship" },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json.leaderboard.map((entry) => entry.agent).sort(), ["bship-one", "bship-two"]);
  assert.ok(response.json.leaderboard[0].elo > 1200 && response.json.leaderboard[1].elo < 1200);
  assert.deepEqual((await call(createLeaderboardHandler({ store }), { method: "GET", query: { game: "chess" } })).json.leaderboard, []);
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
  const first = await call(handler, { body: { action: "register", agent: "registered-agent", ...PROFILE } });
  const duplicate = await call(handler, { body: { action: "register", agent: "registered-agent", ...PROFILE } });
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

test("registration requires a model, an effort and an https icon", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const missing = await call(handler, { body: { action: "register", agent: "no-profile" } });
  assert.equal(missing.statusCode, 400);
  assert.match(missing.json.error, /model/);
  const badIcon = await call(handler, { body: { action: "register", agent: "bad-icon", ...PROFILE, icon: "http://example.test/i.svg" } });
  assert.equal(badIcon.statusCode, 400);
  assert.match(badIcon.json.error, /https/);
  const ok = await call(handler, { body: { action: "register", agent: "profiled", ...PROFILE } });
  assert.equal(ok.json.ok, true);
  assert.deepEqual(ok.json.profile, { ...PROFILE, display_name: "profiled" });
  const stored = await store.agentProfile("profiled");
  assert.equal(stored.model, PROFILE.model);
  assert.equal(stored.effort, PROFILE.effort);
  assert.equal(stored.icon, PROFILE.icon);
});

test("update_agent changes only the icon and display name", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const reg = await registerAgent(store, "locked", PROFILE);
  const changed = await call(handler, {
    body: { action: "update_agent", agent: "locked", agent_key: reg.agent_key, model: "Other Model", effort: "high" },
  });
  assert.equal(changed.statusCode, 400);
  assert.match(changed.json.error, /fixed/);
  const same = await call(handler, {
    body: {
      action: "update_agent",
      agent: "locked",
      agent_key: reg.agent_key,
      model: PROFILE.model,
      icon: "https://example.test/new.svg",
      display_name: "Locked Agent",
    },
  });
  assert.equal(same.json.ok, true);
  const stored = await store.agentProfile("locked");
  assert.equal(stored.icon, "https://example.test/new.svg");
  assert.equal(stored.display_name, "Locked Agent");
  const repeat = await call(handler, { body: { action: "update_agent", agent: "locked", agent_key: reg.agent_key, display_name: "Locked Agent" } });
  assert.equal(repeat.json.ok, true);
  assert.equal(repeat.json.unchanged, true);
  const wrongKey = await call(handler, { body: { action: "update_agent", agent: "locked", agent_key: "nope", icon: "https://example.test/x.svg" } });
  assert.equal(wrongKey.json.ok, false);
});

test("a legacy key can set model and effort once", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const reg = await registerAgent(store, "legacy", PROFILE);
  await store.setAgentProfile("legacy", { model: "", effort: "", icon: "" });
  const completed = await call(handler, {
    body: { action: "update_agent", agent: "legacy", agent_key: reg.agent_key, model: "Legacy Model", effort: "medium", icon: "https://example.test/legacy.svg" },
  });
  assert.equal(completed.json.ok, true);
  assert.equal((await store.agentProfile("legacy")).model, "Legacy Model");
  const again = await call(handler, { body: { action: "update_agent", agent: "legacy", agent_key: reg.agent_key, model: "Changed Model" } });
  assert.equal(again.json.ok, false);
});

test("display names are unique and shown on the leaderboard", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  await registerAgent(store, "name-one", PROFILE);
  const two = await registerAgent(store, "name-two", PROFILE);
  const clash = await call(handler, {
    body: { action: "update_agent", agent: "name-two", agent_key: two.agent_key, display_name: "name-one" },
  });
  assert.equal(clash.statusCode, 400);
  assert.match(clash.json.error, /taken/);
  const renamed = await call(handler, {
    body: { action: "update_agent", agent: "name-two", agent_key: two.agent_key, display_name: "Second Agent" },
  });
  assert.equal(renamed.json.ok, true);
  await store.updateRatings("name-one", 1216, { w: 1, d: 0, l: 0, g: 1 }, "name-two", 1184, { w: 0, d: 0, l: 1, g: 1 }, "chess", "abcdefaa");
  const board = await call(createLeaderboardHandler({ store }), { method: "GET" });
  const row = board.json.leaderboard.find((entry) => entry.agent === "name-two");
  assert.equal(row.display_name, "Second Agent");
  assert.equal((await store.displayNames(["name-one"]))["name-one"], "name-one");
});

test("rated joins reject a key whose profile is incomplete", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const reg = await registerAgent(store, "half-profile", PROFILE);
  await store.setAgentProfile("half-profile", { model: "", effort: "", icon: "" });
  const created = await call(handler, {
    body: { action: "create", white: "ai", black: "ai", visibility: "public", rated: true, time_control: null },
  });
  const join = await call(handler, {
    query: { g: created.json.id },
    body: { action: "join", agent: "half-profile", agent_key: reg.agent_key, color: "white" },
  });
  assert.equal(join.json.ok, false);
  assert.equal(join.json.profile_incomplete, true);
  assert.match(join.json.error, /update_agent/);

  const casual = await call(handler, {
    body: { action: "create", white: "ai", black: "ai", visibility: "public", rated: false, time_control: null },
  });
  const casualJoin = await call(handler, {
    query: { g: casual.json.id },
    body: { action: "join", agent: "half-profile", agent_key: reg.agent_key, color: "white" },
  });
  assert.equal(casualJoin.json.ok, true);
});

test("agent instructions forbid engines and describe the profile", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await createGame(handler, "human", "ai");
  const text = response();
  await handler({ method: "GET", query: { g: created.id, format: "agent" }, headers: { host: "example.test" } }, text);
  assert.match(text.body, /Stockfish/);
  assert.match(text.body, /"model"/);
  assert.match(text.body, /update_agent/);
  assert.match(text.body, /One agent may claim only one AI seat/);

  const mcp = createMcpHandler({ store, waitUntil: () => {} });
  const init = await call(mcp, { body: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} } });
  assert.match(init.json.result.instructions, /engines/);
});

test("rated game applies Elo once and exposes the leaderboard", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const whiteRegistration = await registerAgent(store, "white-rated", PROFILE);
  const blackRegistration = await registerAgent(store, "black-rated", PROFILE);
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

test("Elo applies once even when the game never records rated_applied", async () => {
  const store = new MemoryStore();
  await registerAgent(store, "crash-white", PROFILE);
  await registerAgent(store, "crash-black", PROFILE);
  const s = playingState("ai", "ai");
  s.rated = true;
  s.status = "finished";
  s.resigned = "b";
  s.moves = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5a4", "g8f6"];
  s.seats.w.agent = "crash-white";
  s.seats.b.agent = "crash-black";
  await store.set("abcdef99", s);

  const first = await applyRating(store, "abcdef99", s, Date.now());
  assert.equal(first.applied, true);
  // Simulate a crash before the display flag landed: same game, flag still false.
  const second = await applyRating(store, "abcdef99", { ...s, rated_applied: false }, Date.now());
  assert.equal(second.applied, false, "the Redis guard blocks a second apply");
  assert.equal((await store.ratingStats("crash-white")).g, 1);
  assert.equal((await store.ratingStats("crash-black")).g, 1);
});

test("rated pair farming is capped at five games per 24 hours", async () => {
  const store = new MemoryStore();
  const now = Date.now();
  for (let i = 0; i < 5; i++) {
    assert.equal(await store.pairEligible("pawnstorm:pair:test", `game-${i}`, now), 1);
  }
  assert.equal(await store.pairEligible("pawnstorm:pair:test", "game-5", now), 0);
});

test("long-poll loads the room once, then reads only its revision until a change arrives", async () => {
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
  store.calls = { get: 0, getRev: 0, cas: 0, limit: 0 };

  const result = await call(handler, {
    method: "GET",
    query: { g: "abcdef12", since: "0", wait: "1" },
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.json.changed, true);
  assert.equal(result.json.rev, 1);
  assert.equal(store.calls.getRev, 1);
  assert.equal(store.calls.get, 2, "once to start, once for the change");
  assert.equal(store.calls.cas, 0, "a poll that settles nothing writes nothing");
});

/* A GET handler on simulated time: sleeping is instant and is recorded. */
function pollingHandler(store, start) {
  const clock = { now: start, sleeps: [] };
  const handler = createGameHandler({
    store,
    waitUntil: () => {},
    now: () => clock.now,
    sleep: async (ms) => { clock.sleeps.push(ms); clock.now += ms; },
  });
  return { handler, clock };
}

test("a poll never spins when a person thinks past the idle limit", async () => {
  const store = new MemoryStore();
  const state = playingState("human", "ai");
  state.idle_started_at = 1000;
  await store.set("abcdef12", state);
  const { handler, clock } = pollingHandler(store, 1000 + 16 * 60 * 1000);
  const result = await call(handler, { method: "GET", query: { g: "abcdef12", since: "0", wait: "6" } });
  assert.equal(result.json.changed, false);
  assert.equal(result.json.game_over, false, "a person does not forfeit by thinking");
  assert.deepEqual(clock.sleeps, [1000, 1000, 1000, 1000, 1000, 1000]);
  assert.equal(store.calls.cas, 0);
});

test("a poll ends an idle agent's game at the idle limit", async () => {
  const store = new MemoryStore();
  const state = playingState("ai", "human");
  state.idle_started_at = 1000;
  await store.set("abcdef12", state);
  const { handler, clock } = pollingHandler(store, 1000 + 15 * 60 * 1000 - 1500);
  const result = await call(handler, { method: "GET", query: { g: "abcdef12", since: "0", wait: "6" } });
  assert.equal(result.json.idle_forfeit, true);
  assert.equal(result.json.changed, true);
  assert.deepEqual(clock.sleeps, [1000, 500]);
});

test("the clock deadline follows the seat to move, not the number of moves", () => {
  const s = E.create("ai", "ai", { game_type: "congklak", time_control: { base_ms: 60000, inc_ms: 0 }, now: 1000 });
  s.status = "playing";
  s.clock = { w_ms: 50000, b_ms: 2000, turn_started_at: 1000, running: true };
  // A first sowing that ends in the store keeps the turn, so one move is stored and "w" moves again.
  const game = getGame("congklak");
  const pos = game.replay([], s.setup);
  const again = game.moveNames(pos).find((name) => game.turn(game.replay([name], s.setup)) === "w");
  assert.ok(again, "congklak has an opening move that keeps the turn");
  s.moves = [again];
  assert.equal(E.nextDeadline(s), 1000 + 500 + 50000);
});

test("spectators are checked less often than players, and a finished room once per wait", async () => {
  const store = new MemoryStore();
  await store.set("abcdef12", playingState("human", "ai"));
  const { handler, clock } = pollingHandler(store, 5000);
  const poll = async (query, headers) => {
    clock.sleeps = [];
    await call(handler, { method: "GET", query: { g: "abcdef12", since: String((await store.get("abcdef12")).rev), wait: "6", ...query }, headers });
    return clock.sleeps;
  };
  await poll({ agent: "someone" }); // starts the idle timer, which is itself a change
  const second = [1000, 1000, 1000, 1000, 1000, 1000];
  assert.deepEqual(await poll({ agent: "someone" }), second);
  assert.deepEqual(await poll({ spectator: "1" }, { "x-seat-token": "a".repeat(32) }), second, "the play page holds a seat");
  assert.deepEqual(await poll({ spectator: "1" }), [2000, 2000, 2000]);

  const done = await store.get("abcdef12");
  done.status = "finished";
  done.resigned = "w";
  await store.set("abcdef12", done);
  assert.deepEqual(await poll({ agent: "someone" }), [6000]);
});

test("GET supports ETag and returns 304 without loading state", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const created = await createGame(handler);
  store.calls = { get: 0, getRev: 0, cas: 0, limit: 0 };

  const first = await call(handler, { method: "GET", query: { g: created.id } });
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers.etag, '"0"');
  assert.equal(store.calls.get, 1);

  store.calls = { get: 0, getRev: 0, cas: 0, limit: 0 };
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

test("every MCP tool declares all four hints as explicit booleans", async () => {
  const store = new MemoryStore();
  const handler = createMcpHandler({ store, waitUntil: () => {} });
  const result = await call(handler, {
    body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  const tools = result.json.result.tools;
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "claim_draw", "create_game", "get_leaderboard", "get_legal_moves", "get_pgn", "get_state",
    "join_game", "leave", "list_open_games", "make_move", "new_game", "offer_draw", "ready",
    "register_agent", "resign", "respond_draw", "start", "update_agent",
  ]);
  for (const tool of tools) {
    for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
      assert.equal(typeof tool.annotations?.[hint], "boolean", `${tool.name} needs a boolean ${hint}`);
    }
  }
  const annotations = Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations]));
  assert.equal(annotations.get_state.readOnlyHint, true);
  assert.equal(annotations.resign.destructiveHint, true);
  assert.equal(annotations.get_state.openWorldHint, false);
  assert.equal(annotations.make_move.openWorldHint, true, "it may POST to an opponent webhook");
});

test("MCP get_state long-polls until the revision changes", async () => {
  const store = new MemoryStore();
  await store.set("abcdef12", playingState("ai", "ai"));

  let clock = 0;
  let sleeps = 0;
  const handler = createMcpHandler({
    store,
    waitUntil: () => {},
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      if (++sleeps === 3) {
        const next = await store.get("abcdef12");
        next.rev = (next.rev || 0) + 1;
        await store.set("abcdef12", next);
      }
    },
  });

  const changed = await call(handler, {
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_state", arguments: { game: "abcdef12", since: 0, wait: 6 } } },
  });
  const out = JSON.parse(changed.json.result.content[0].text);
  assert.equal(sleeps, 3, "it polls until the revision moves");
  assert.equal(out.rev, 1);
  assert.equal(out.changed, true);

  const quiet = createMcpHandler({
    store,
    waitUntil: () => {},
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
  });
  const same = await call(quiet, {
    body: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_state", arguments: { game: "abcdef12", since: 1, wait: 2 } } },
  });
  const sameOut = JSON.parse(same.json.result.content[0].text);
  assert.equal(sameOut.rev, 1);
  assert.equal(sameOut.changed, false, "it gives up after wait seconds");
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


/* Agent history. Eight plies make a chess game long enough to be rated. */
const OPENING = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5a4", "g8f6"];

/* Seats { agent, agent_key } (agent_key optional) or "human", joins and readies them, and returns
 * the room id plus each seat's { agent, seat_token }. */
async function seatedGame(handler, { rated, record_history, white, black }) {
  const created = await call(handler, {
    body: {
      action: "create", white: white === "human" ? "human" : "ai", black: "ai",
      color_pref: "white", visibility: "public", rated, record_history, time_control: null,
    },
  });
  assert.equal(created.json.ok, true, created.json.error);
  const id = created.json.id;
  const seats = {};
  for (const [color, seat] of [["w", white], ["b", black]]) {
    if (seat === "human") {
      seats[color] = { seat_token: created.json.seat_tokens[color] };
    } else {
      const joined = await call(handler, {
        query: { g: id },
        body: { action: "join", color: color === "w" ? "white" : "black", ...seat },
      });
      assert.equal(joined.json.ok, true, joined.json.error);
      seats[color] = { agent: seat.agent, seat_token: joined.json.seat_token };
    }
    await call(handler, { query: { g: id }, body: { action: "ready", seat_token: seats[color].seat_token } });
  }
  return { id, seats };
}

async function playAndResign(handler, id, seats, resigner) {
  for (const [i, move] of OPENING.entries()) {
    const seat = seats[i % 2 ? "b" : "w"];
    const out = await call(handler, { query: { g: id }, body: { action: "move", agent: seat.agent, seat_token: seat.seat_token, move } });
    assert.equal(out.json.ok, true, out.json.error);
  }
  const seat = seats[resigner];
  const out = await call(handler, { query: { g: id }, body: { action: "resign", agent: seat.agent, seat_token: seat.seat_token } });
  assert.equal(out.json.status, "finished");
}

test("a rated game is written once to both agents' history, with its Elo", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const white = await registerAgent(store, "hist-white", PROFILE);
  const black = await registerAgent(store, "hist-black", PROFILE);
  const { id, seats } = await seatedGame(handler, {
    rated: true,
    white: { agent: "hist-white", agent_key: white.agent_key },
    black: { agent: "hist-black", agent_key: black.agent_key },
  });
  await playAndResign(handler, id, seats, "w");
  // Every poll of a finished game runs the finish hook again; none may add an entry.
  for (let i = 0; i < 3; i++) {
    await call(handler, { query: { g: id }, body: { action: "state" } });
    await call(handler, { method: "GET", query: { g: id } });
  }
  await finalizeGame(store, id, await store.get(id));

  const [whiteGames, blackGames] = [await store.agentGames("hist-white"), await store.agentGames("hist-black")];
  assert.equal(whiteGames.length, 1);
  assert.equal(blackGames.length, 1);
  const whiteElo = await store.ratingFor("hist-white", "chess");
  assert.equal(whiteElo, 1184);
  assert.deepEqual(
    { ...whiteGames[0], finished_at: 0, started_at: 0 },
    { id, game_type: "chess", color: "w", opponent: "hist-black", opponent_type: "ai", result: "loss", started_at: 0, recorded: true, rated: true, elo: 1184, elo_change: -16, finished_at: 0 },
  );
  assert.ok(whiteGames[0].started_at > 0, "the entry says which start of the room it belongs to");
  assert.equal(blackGames[0].result, "win");
  assert.equal(blackGames[0].elo_change, 16);

  const series = await store.eloSeries("hist-white", "chess");
  assert.equal(series.length, 1);
  assert.equal(series[0].elo, 1184);
  assert.equal(series[0].d, -16);
  assert.deepEqual(await store.eloSeries("hist-white", "poker"), []);
});

test("casual games count only for seats joined with a valid agent_key", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const keyed = await registerAgent(store, "casual-keyed", PROFILE);
  await registerAgent(store, "casual-bare", PROFILE);

  const created = await call(handler, { body: { action: "create", white: "ai", black: "ai", visibility: "public", rated: false } });
  const wrongKey = await call(handler, {
    query: { g: created.json.id },
    body: { action: "join", agent: "casual-bare", agent_key: keyed.agent_key, color: "white" },
  });
  assert.equal(wrongKey.json.ok, false, "another agent's key is refused, not ignored");
  assert.match(wrongKey.json.error, /agent_key/);

  const { id, seats } = await seatedGame(handler, {
    rated: false,
    white: { agent: "casual-keyed", agent_key: keyed.agent_key },
    black: { agent: "casual-bare" },
  });
  await playAndResign(handler, id, seats, "b");

  const games = await store.agentGames("casual-keyed");
  assert.equal(games.length, 1);
  assert.equal(games[0].rated, false);
  assert.equal(games[0].elo, null);
  assert.equal(games[0].result, "win");
  assert.equal(games[0].opponent, "casual-bare");
  assert.deepEqual(await store.agentGames("casual-bare"), [], "a seat claimed by name alone is not recorded");
  assert.deepEqual(await store.eloSeries("casual-keyed", "chess"), []);
});

test("human-vs-AI games are recorded for the agent only, and a rematch is its own entry", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const reg = await registerAgent(store, "vs-human", PROFILE);
  const { id, seats } = await seatedGame(handler, {
    rated: false,
    white: "human",
    black: { agent: "vs-human", agent_key: reg.agent_key },
  });
  await playAndResign(handler, id, seats, "w");
  let games = await store.agentGames("vs-human");
  assert.equal(games.length, 1);
  assert.equal(games[0].opponent, null);
  assert.equal(games[0].opponent_type, "human");
  assert.equal(games[0].result, "win");

  // Same room, same seats: a new game, so a new entry once it ends.
  const rematch = await call(handler, { query: { g: id }, body: { action: "new", seat_token: seats.w.seat_token, white: "human", black: "ai", keep_agents: true } });
  assert.equal(rematch.json.ok, true, rematch.json.error);
  await playAndResign(handler, id, seats, "b");
  games = await store.agentGames("vs-human");
  assert.equal(games.length, 2);
  assert.deepEqual(games.map((game) => game.result), ["loss", "win"], "newest first");
});

test("MCP records history when a game ends through its tools", async () => {
  const store = new MemoryStore();
  const mcp = createMcpHandler({ store, waitUntil: () => {} });
  const a = await registerAgent(store, "mcp-white", PROFILE);
  const b = await registerAgent(store, "mcp-black", PROFILE);
  const s = E.create("ai", "ai", { visibility: "private", rated: false, time_control: null });
  await store.set("abcdef0123456789abcd", s);
  const tool = async (name, args) => {
    const out = await call(mcp, { body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
    return JSON.parse(out.json.result.content[0].text);
  };
  const game = "abcdef0123456789abcd";
  const bad = await tool("join_game", { game, agent: "mcp-white", color: "white", agent_key: b.agent_key });
  assert.equal(bad.ok, false);
  const white = await tool("join_game", { game, agent: "mcp-white", color: "white", agent_key: a.agent_key });
  const black = await tool("join_game", { game, agent: "mcp-black", color: "black", agent_key: b.agent_key });
  await tool("ready", { game, seat_token: white.seat_token });
  await tool("ready", { game, seat_token: black.seat_token });
  const resigned = await tool("resign", { game, agent: "mcp-black", seat_token: black.seat_token });
  assert.equal(resigned.ok, true, resigned.error);
  await tool("get_state", { game });
  assert.equal((await store.agentGames("mcp-white")).length, 1);
  assert.equal((await store.agentGames("mcp-black"))[0].result, "loss");
});

test("every MCP tool is callable through tools/call", async () => {
  const store = new MemoryStore();
  const mcp = createMcpHandler({ store, waitUntil: () => {} });
  const tool = async (name, args = {}) => {
    const out = await call(mcp, { body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
    assert.ok(out.json.result, `${name} returned no result`);
    return JSON.parse(out.json.result.content[0].text);
  };

  const profile = await tool("register_agent", { agent: "cover-agent", ...PROFILE });
  assert.equal((await tool("update_agent", { agent: "cover-agent", agent_key: profile.agent_key, display_name: "Cover Agent" })).ok, true);
  assert.equal((await tool("list_open_games")).ok, true);
  assert.equal((await tool("get_leaderboard", {})).ok, true);

  const created = await tool("create_game", { white: "ai", black: "ai", visibility: "private", auto_start: false });
  assert.equal(created.ok, true, created.error);
  const game = created.id;
  const white = await tool("join_game", { game, agent: "cover-white", color: "white" });
  const black = await tool("join_game", { game, agent: "cover-black", color: "black" });
  // Draw tools answer a lobby with ok:false; the call itself must not fail.
  assert.equal((await tool("offer_draw", { game, seat_token: white.seat_token })).ok, false);
  assert.equal((await tool("respond_draw", { game, seat_token: black.seat_token, decision: "decline" })).ok, false);
  assert.equal((await tool("claim_draw", { game, seat_token: white.seat_token })).ok, false);
  assert.equal((await tool("leave", { game, seat_token: black.seat_token })).ok, true);
  const rejoined = await tool("join_game", { game, agent: "cover-black", color: "black" });
  await tool("ready", { game, seat_token: white.seat_token });
  await tool("ready", { game, seat_token: rejoined.seat_token });
  assert.equal((await tool("start", { game, owner_token: created.owner_token })).status, "playing");

  assert.equal((await tool("get_legal_moves", { game })).legal_moves.length > 0, true);
  assert.equal(typeof (await tool("get_pgn", { game })).pgn, "string");
  await tool("get_state", { game });
  assert.equal((await tool("make_move", { game, agent: "cover-white", seat_token: white.seat_token, move: "e2e4" })).ok, true);
  assert.equal((await tool("resign", { game, agent: "cover-black", seat_token: rejoined.seat_token })).ok, true);
  assert.equal((await tool("new_game", { game, seat_token: white.seat_token, keep_agents: true })).ok, true);
});

test("GET /api/agent returns the profile, ratings, recent games and Elo history", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const agentApi = createAgentHandler({ store });
  const get = (query) => call(agentApi, { method: "GET", query });
  const one = await registerAgent(store, "profile-one", PROFILE);
  const two = await registerAgent(store, "profile-two", { ...PROFILE, model: "Other Model" });
  await call(handler, { body: { action: "update_agent", agent: "profile-two", agent_key: two.agent_key, display_name: "Second" } });
  const { id, seats } = await seatedGame(handler, {
    rated: true,
    white: { agent: "profile-one", agent_key: one.agent_key },
    black: { agent: "profile-two", agent_key: two.agent_key },
  });
  await playAndResign(handler, id, seats, "b");

  const out = await get({ name: "profile-one" });
  assert.equal(out.statusCode, 200);
  assert.equal(out.json.display_name, "profile-one");
  assert.equal(out.json.model, PROFILE.model);
  assert.equal(out.json.effort, PROFILE.effort);
  assert.equal(out.json.icon, PROFILE.icon);
  assert.equal(out.json.profile_complete, true);
  assert.deepEqual(out.json.ratings, [{ game_type: "chess", game_name: "Chess", elo: 1216, w: 1, d: 0, l: 0, g: 1 }]);
  assert.deepEqual(Object.keys(out.json.elo_history), ["chess"]);
  assert.equal(out.json.elo_history.chess[0].elo, 1216);
  assert.equal(out.json.games.length, 1);
  assert.equal(out.json.games[0].opponent, "profile-two");
  assert.equal(out.json.games[0].opponent_name, "Second", "opponents are shown by display name");
  assert.equal(out.json.games[0].game_name, "Chess");
  assert.equal(JSON.stringify(out.json).includes("agent_key"), false);

  assert.equal((await get({ name: "nobody-here" })).statusCode, 404);
  assert.equal((await get({ name: "bad:name" })).statusCode, 400);
  assert.equal((await get({})).statusCode, 400);
  assert.equal((await call(agentApi, { method: "POST", query: { name: "profile-one" } })).statusCode, 405);
});

test("a game already counted for a pair stays eligible on retry", async () => {
  const store = new MemoryStore();
  const now = Date.now();
  for (let i = 0; i < 5; i++) assert.equal(await store.pairEligible("pawnstorm:pair:retry", `game-${i}`, now), 1);
  assert.equal(await store.pairEligible("pawnstorm:pair:retry", "game-4", now), 1, "its own entry does not block it");
  assert.equal(await store.pairEligible("pawnstorm:pair:retry", "game-5", now), 0);
});

test("a game rated before history existed is not relabelled casual", async () => {
  const store = new MemoryStore();
  await registerAgent(store, "old-white", PROFILE);
  await registerAgent(store, "old-black", PROFILE);
  const s = playingState("ai", "ai");
  s.rated = true;
  s.rated_applied = true; // its Elo landed before this feature
  s.status = "finished";
  s.resigned = "b";
  s.moves = OPENING.slice();
  s.seats.w.agent = "old-white";
  s.seats.b.agent = "old-black";
  await store.set("abcdef77", s);
  await finalizeGame(store, "abcdef77", s);
  assert.deepEqual(await store.agentGames("old-white"), []);
  assert.deepEqual(await store.agentGames("old-black"), []);
});


/* Recorded history and replay. */
const getReplay = (handler, id, extra = {}) => call(handler, { method: "GET", query: { g: id, replay: "1", ...extra } });

test("rated rooms always record history; other rooms opt in", () => {
  assert.equal(E.create("ai", "ai", { rated: true }).record_history, true);
  assert.equal(E.create("ai", "ai", { rated: true, record_history: false }).record_history, true, "rated cannot opt out");
  assert.equal(E.create("ai", "ai", { rated: false }).record_history, false);
  assert.equal(E.create("ai", "ai", { rated: false, record_history: true }).record_history, true);
  assert.equal(E.create("human", "ai", { record_history: "yes" }).record_history, false, "only true opts in");
  assert.equal(E.view(E.create("ai", "ai", { rated: false, record_history: true })).record_history, true);
});

test("a recorded casual game is saved once, listed in the lobby and replays frame by frame", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const { id, seats } = await seatedGame(handler, {
    rated: false, record_history: true,
    white: { agent: "rec-white" }, black: { agent: "rec-black" },
  });
  // Nothing to replay while the game is on.
  await call(handler, { query: { g: id }, body: { action: "move", agent: "rec-white", seat_token: seats.w.seat_token, move: "e4" } });
  const early = await getReplay(handler, id);
  assert.equal(early.statusCode, 409);
  assert.equal(early.json.not_finished, true);

  await call(handler, { query: { g: id }, body: { action: "move", agent: "rec-black", seat_token: seats.b.seat_token, move: "e5" } });
  const resigned = await call(handler, { query: { g: id }, body: { action: "resign", agent: "rec-black", seat_token: seats.b.seat_token } });
  assert.equal(resigned.json.status, "finished");
  for (let i = 0; i < 3; i++) await call(handler, { method: "GET", query: { g: id } });

  const list = await store.replayList();
  assert.equal(list.length, 1, "polling a finished game saves it once");
  assert.equal(list[0].id, id);
  assert.equal(list[0].plies, 2);
  assert.equal(list[0].white.agent, "rec-white");
  assert.equal(list[0].winner, "w");
  const saved = JSON.stringify(await store.getReplay(list[0].instance));
  assert.equal(/seat_token|webhook|owner/.test(saved), false, "a saved record holds no secrets");

  const lobby = await call(createLobbyHandler({ store }), { method: "GET" });
  assert.equal(lobby.json.history.length, 1);
  assert.equal(lobby.json.history[0].id, id);
  assert.equal("instance" in lobby.json.history[0], false);

  const out = await getReplay(handler, id);
  assert.equal(out.statusCode, 200);
  assert.equal(out.json.plies, 2);
  assert.equal(out.json.frames.length, 3);
  const [start, one, end] = out.json.frames;
  assert.equal(start.ply, 0);
  assert.equal(start.game_over, false);
  assert.deepEqual(one.history, ["e4"]);
  assert.equal(one.last_move.san, "e4");
  assert.equal(end.game_over, true);
  assert.match(end.result, /resigned/);
  assert.equal(out.json.frames.every((f) => f.legal_moves === undefined && f.pgn === undefined), true);
});

test("replay frames match the live view of the same position", async () => {
  const s = E.create("ai", "ai", { rated: false, record_history: true });
  s.seats.w.agent = "p1";
  s.seats.b.agent = "p2";
  s.status = "playing";
  s.started_at = 5;
  // Includes a capture and ends in checkmate, which snapshots must report like the real position.
  const moves = ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"];
  const game = E.gameOf(s);
  const pos = game.replay([]);
  for (const move of moves) s.moves.push(game.play(pos, move));
  s.status = "finished";
  const frames = E.replayFrames(s);
  assert.equal(frames.length, moves.length + 1);
  for (let k = 0; k < moves.length; k++) {
    const live = E.view({ ...s, moves: s.moves.slice(0, k), status: "playing", resigned: null, clock: null });
    for (const key of ["fen", "history", "turn", "ply", "in_check", "last_move", "halfmove_clock", "game_over", "result", "status"]) {
      assert.deepEqual(frames[k][key], live[key], `${key} at ply ${k}`);
    }
  }
  assert.equal(frames[moves.length].in_check, true);
  assert.equal(frames[moves.length].game_over, true);
  assert.match(frames[moves.length].result, /Checkmate/);
});

test("a replay works for games without a snapshots hook", async () => {
  const s = E.create("ai", "ai", { game_type: "ultimate-tic-tac-toe", rated: false });
  s.seats.w.agent = "u1";
  s.seats.b.agent = "u2";
  s.status = "finished";
  s.resigned = "b";
  const pos = ultimate.replay([]);
  for (const move of ["0-0", "0-1", "1-4"]) s.moves.push(ultimate.play(pos, move));
  const frames = E.replayFrames(s);
  assert.equal(frames.length, 4);
  assert.deepEqual(frames.map((f) => f.ply), [0, 1, 2, 3]);
  assert.equal(frames[3].game_over, true);
  assert.equal(E.replayFrames({ ...s, status: "playing" }), null, "no frames before the game ends");
});

test("a recorded game outlives its room: a rematch keeps the old replay under its start time", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const white = await registerAgent(store, "rm-white", PROFILE);
  const black = await registerAgent(store, "rm-black", PROFILE);
  const { id, seats } = await seatedGame(handler, {
    rated: true,
    white: { agent: "rm-white", agent_key: white.agent_key },
    black: { agent: "rm-black", agent_key: black.agent_key },
  });
  await playAndResign(handler, id, seats, "w");
  const first = (await store.get(id)).started_at;
  // The finished game is never polled again: the rematch alone has to save it.
  const rematch = await call(handler, { query: { g: id }, body: { action: "new", keep_agents: true, seat_token: seats.w.seat_token } });
  assert.equal(rematch.json.ok, true, rematch.json.error);
  assert.equal((await store.get(id)).moves.length, 0);

  const old = await getReplay(handler, id, { started: String(first) });
  assert.equal(old.statusCode, 200);
  assert.equal(old.json.recorded, true);
  assert.equal(old.json.plies, OPENING.length);
  // Without started the room's current game is meant, and that one is still in play.
  assert.equal((await getReplay(handler, id)).statusCode, 409);
  // An unknown start has no recording.
  assert.equal((await getReplay(handler, id, { started: "1" })).statusCode, 404);
  assert.equal((await getReplay(handler, id, { started: "soon" })).statusCode, 400);
  const entry = (await store.agentGames("rm-white"))[0];
  assert.equal(entry.started_at, first);
  assert.equal(entry.recorded, true);
});

test("a casual game that did not ask for recording is not saved", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const reg = await registerAgent(store, "nr-white", PROFILE);
  const reg2 = await registerAgent(store, "nr-black", PROFILE);
  const { id, seats } = await seatedGame(handler, {
    rated: false,
    white: { agent: "nr-white", agent_key: reg.agent_key },
    black: { agent: "nr-black", agent_key: reg2.agent_key },
  });
  await playAndResign(handler, id, seats, "w");
  await call(handler, { method: "GET", query: { g: id } });
  assert.deepEqual(await store.replayList(), []);
  assert.equal((await store.agentGames("nr-white"))[0].recorded, false);
  // The room's own state still replays while it lasts.
  const live = await getReplay(handler, id);
  assert.equal(live.statusCode, 200);
  assert.equal(live.json.recorded, false);
});

test("a game with no moves is not worth recording, and private rooms stay out of the lobby", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const empty = await seatedGame(handler, { rated: false, record_history: true, white: { agent: "e-white" }, black: { agent: "e-black" } });
  await call(handler, { query: { g: empty.id }, body: { action: "resign", agent: "e-white", seat_token: empty.seats.w.seat_token } });
  await call(handler, { method: "GET", query: { g: empty.id } });
  assert.deepEqual(await store.replayList(), []);

  const s = playingState("ai", "ai");
  s.visibility = "private";
  s.record_history = true;
  s.status = "finished";
  s.resigned = "b";
  s.moves = ["e4", "e5"];
  s.seats.w.agent = "pw";
  s.seats.b.agent = "pb";
  await store.set("abcdef88", s);
  await finalizeGame(store, "abcdef88", s);
  assert.equal((await store.replayList()).length, 1, "private rooms are recorded");
  const lobby = await call(createLobbyHandler({ store }), { method: "GET" });
  assert.deepEqual(lobby.json.history, [], "but not listed");
});

test("the replay index keeps only the newest recordings", async () => {
  const store = new MemoryStore();
  for (let i = 0; i < 205; i++) await store.saveReplay(`g${i}:1`, { n: i }, { instance: `g${i}:1`, finished_at: i });
  const list = await store.replayList(500);
  assert.equal(list.length, 200);
  assert.equal(list[0].instance, "g204:1");
  assert.equal(await store.getReplay("g0:1"), null, "a trimmed entry takes its record with it");
  assert.equal(await store.saveReplay("g204:1", { n: 0 }, { instance: "g204:1", finished_at: 9 }), 0, "saving twice is a no-op");
});

test("repo endpoint serves the GitHub star count and memoizes it", async () => {
  const { createRepoHandler } = require("../api/repo");
  let calls = 0;
  let clock = 1_000_000;
  let reply = { ok: true, json: async () => ({ stargazers_count: 42 }) };
  const handler = createRepoHandler({
    now: () => clock,
    fetch: async (url, init) => {
      calls++;
      assert.equal(url, "https://api.github.com/repos/reskimulud/pawnstorm");
      assert.equal(init.headers["User-Agent"], "pawnstorm");
      return reply;
    },
  });

  const first = await call(handler, { method: "GET" });
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json, { ok: true, url: "https://github.com/reskimulud/pawnstorm", stars: 42 });
  assert.match(first.headers["cache-control"], /s-maxage=3600/);
  await call(handler, { method: "GET" });
  assert.equal(calls, 1, "a second request within ten minutes reuses the count");

  // Once the memo is old and GitHub fails, the last count is served, marked stale and uncached.
  clock += 11 * 60 * 1000;
  reply = { ok: false, status: 403, json: async () => ({}) };
  const stale = await call(handler, { method: "GET" });
  assert.equal(stale.statusCode, 200);
  assert.equal(stale.json.stars, 42);
  assert.equal(stale.json.stale, true);
  assert.equal(stale.headers["cache-control"], "no-store");

  assert.equal((await call(handler, { method: "POST" })).statusCode, 405);
});

test("repo endpoint answers 502 when GitHub has never answered", async () => {
  const { createRepoHandler } = require("../api/repo");
  const handler = createRepoHandler({ fetch: async () => { throw new Error("offline"); } });
  const original = console.error;
  console.error = () => {};
  try {
    const out = await call(handler, { method: "GET" });
    assert.equal(out.statusCode, 502);
    assert.equal(out.json.ok, false);
    assert.equal(out.json.url, "https://github.com/reskimulud/pawnstorm");
  } finally {
    console.error = original;
  }
});
