const assert = require("node:assert/strict");
const test = require("node:test");
const E = require("../api/_engine");
const { createGameHandler } = require("../api/game");
const { createLobbyHandler } = require("../api/lobby");
const { MemoryStore } = require("./memory-store");
const { getGame, gameIds } = require("../api/_games");
const { getBot, botGameIds } = require("../api/_bots");
const chessBot = require("../api/_bots/chess");
const connectFourBot = require("../api/_bots/connect-four");
const ultimateBot = require("../api/_bots/ultimate-tic-tac-toe");
const battleshipBot = require("../api/_bots/battleship");
const pokerBot = require("../api/_bots/poker");
const congklakBot = require("../api/_bots/congklak");
const mod = require("../public/chess.js");
const Chess = mod.Chess || mod;

const chess = getGame("chess");
const connectFour = getGame("connect-four");
const ultimate = getGame("ultimate-tic-tac-toe");
const battleship = getGame("battleship");
const poker = getGame("poker");
const congklak = getGame("congklak");

/* A deterministic random source, so a failing run can be repeated. */
function seeded(seed) {
  let x = seed;
  return () => (x = (x * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}

function response() {
  return {
    statusCode: 200, headers: {}, body: "",
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(body = "") { this.body = body; },
  };
}
async function call(handler, { method = "POST", query = {}, body } = {}) {
  const res = response();
  await handler({ method, query, headers: { host: "example.test" }, body }, res);
  return { ...res, json: res.body ? JSON.parse(res.body) : null };
}

test("every game has a bot", () => {
  assert.deepEqual(botGameIds().sort(), gameIds().sort());
});

/* ---------- Chess ---------- */

function perft(board, depth) {
  if (!depth) return 1;
  let nodes = 0;
  for (const move of board.generate()) {
    if (!board.make(move)) continue;
    nodes += depth === 1 ? 1 : perft(board, depth - 1);
    board.unmake();
  }
  return nodes;
}

test("the chess bot's move generator agrees with known perft counts", () => {
  const { Board } = chessBot._internals;
  const cases = [
    ["rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", [20, 400, 8902]],
    // Castling, en passant, promotion and pins all show up in these positions.
    ["r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", [48, 2039, 97862]],
    ["8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", [14, 191, 2812, 43238]],
    ["r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", [6, 264, 9467]],
    ["rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", [44, 1486, 62379]],
  ];
  for (const [fen, counts] of cases) {
    counts.forEach((expected, i) => assert.equal(perft(new Board(fen), i + 1), expected, `${fen} depth ${i + 1}`));
  }
});

test("the chess bot finds a mate in one and takes a hanging queen", () => {
  const pick = (fen, level) => chessBot.choose(chess, new Chess(fen), { level, random: seeded(1), moves: [] });
  assert.equal(pick("r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4", "medium"), "h5f7");
  assert.equal(pick("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", "medium"), "a1a8");
  assert.equal(pick("rnb1kbnr/pppp1ppp/8/4p3/4P2q/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3", "medium"), "f3h4");
});

test("chess bots at every level only play legal moves, to the end of a game", () => {
  for (const level of ["easy", "medium"]) {
    const pos = chess.replay([]);
    const moves = [];
    const random = seeded(7);
    while (!chess.ending(pos, moves) && moves.length < 80) {
      const choice = chessBot.choose(chess, pos, { level, random, moves });
      const played = chess.play(pos, choice);
      assert.ok(played, `${level} bot played an illegal move '${choice}'`);
      moves.push(played);
    }
    assert.ok(moves.length > 20);
  }
});

test("a harder chess bot beats an easy one", () => {
  const pos = chess.replay([]);
  const moves = [];
  const random = seeded(11);
  while (!chess.ending(pos, moves) && moves.length < 160) {
    const level = pos.turn() === "w" ? "medium" : "easy";
    moves.push(chess.play(pos, chessBot.choose(chess, pos, { level, random, moves })));
  }
  assert.equal(chess.ending(pos, moves)?.winner, "w");
});

/* ---------- Connect Four ---------- */

test("the Connect Four bot takes a win and blocks a loss", () => {
  const random = seeded(3);
  // White has A, B, C on the bottom row; D wins.
  let pos = connectFour.replay(["A", "G", "B", "G", "C"]);
  pos = connectFour.replay(["A", "G", "B", "G", "C", "F"]);
  assert.equal(connectFourBot.choose(connectFour, pos, { color: "w", level: "medium", random }), "D");
  // Black threatens A-B-C on the bottom row after white wanders off: white to move must block at D.
  pos = connectFour.replay(["G", "A", "G", "B", "F", "C"]);
  assert.equal(connectFourBot.choose(connectFour, pos, { color: "w", level: "medium", random }), "D");
});

test("a harder Connect Four bot beats an easier one from either side", () => {
  const play = (first, second) => {
    const pos = connectFour.replay([]);
    const random = seeded(5);
    while (!connectFour.ending(pos)) {
      const level = pos.turn === "w" ? first : second;
      assert.ok(connectFour.play(pos, connectFourBot.choose(connectFour, pos, { color: pos.turn, level, random })));
    }
    return connectFour.ending(pos).winner;
  };
  assert.equal(play("medium", "easy"), "w");
  assert.equal(play("easy", "medium"), "b");
});

/* ---------- Ultimate Tic-Tac-Toe ---------- */

test("the Ultimate Tic-Tac-Toe bot's rules match the game module move for move", () => {
  const { State } = ultimateBot._internals;
  const random = seeded(3);
  for (let g = 0; g < 60; g++) {
    const pos = ultimate.replay([]);
    while (!ultimate.ending(pos)) {
      const s = State.from(pos, "w");
      const mine = s.moves([]).map((m) => `${(m / 9) | 0}-${m % 9}`).sort();
      assert.deepEqual(mine, ultimate.moveNames(pos).sort());
      const names = ultimate.moveNames(pos);
      const move = names[Math.floor(random() * names.length)];
      ultimate.play(pos, move);
      const [b, c] = move.split("-").map(Number);
      s.play(b * 9 + c);
      const e = ultimate.ending(pos);
      assert.equal(s.result, e ? (e.winner ? (e.winner === "w" ? 1 : 2) : 3) : 0);
    }
  }
});

test("the Ultimate Tic-Tac-Toe bot plays legal moves and a harder level wins", () => {
  const pos = ultimate.replay([]);
  const random = seeded(9);
  while (!ultimate.ending(pos)) {
    const level = pos.turn === "w" ? "medium" : "easy";
    assert.ok(ultimate.play(pos, ultimateBot.choose(ultimate, pos, { color: pos.turn, level, random })));
  }
  assert.equal(ultimate.ending(pos).winner, "w");
});

/* ---------- Battleship ---------- */

test("the Battleship bot places a legal fleet and never repeats a shot", () => {
  const random = seeded(2);
  const pos = battleship.replay([]);
  while (!battleship.ending(pos)) {
    const choice = battleshipBot.choose(battleship, pos, { color: pos.turn, level: "hard", random });
    assert.ok(battleship.play(pos, choice), `illegal '${choice}'`);
  }
  assert.equal(pos.placements.w.length, 5);
  const keys = pos.shots.w.map((s) => `${s.row},${s.col}`);
  assert.equal(new Set(keys).size, keys.length);
});

test("the Battleship bot never looks at where the opponent put its ships", () => {
  const random = seeded(4);
  const pos = battleship.replay([]);
  while (pos.phase === "placement") battleship.play(pos, battleshipBot.choose(battleship, pos, { color: pos.turn, level: "hard", random }));
  for (let i = 0; i < 12; i++) battleship.play(pos, battleshipBot.choose(battleship, pos, { color: pos.turn, level: "hard", random }));
  const blind = { ...pos, placements: { w: pos.placements.w, get b() { throw new Error("peeked at the opponent's fleet"); } } };
  for (const level of ["easy", "medium", "hard"]) {
    assert.match(battleshipBot.choose(battleship, blind, { color: "w", level, random }), /^S:[A-J]\d+$/);
  }
});

test("a hard Battleship bot beats an easy one more often than not", () => {
  let hardWins = 0;
  for (let i = 0; i < 20; i++) {
    const pos = battleship.replay([]);
    const random = seeded(100 + i);
    const hardIs = i % 2 ? "b" : "w";
    while (!battleship.ending(pos)) {
      const level = pos.turn === hardIs ? "hard" : "easy";
      battleship.play(pos, battleshipBot.choose(battleship, pos, { color: pos.turn, level, random }));
    }
    if (battleship.ending(pos).winner === hardIs) hardWins++;
  }
  assert.ok(hardWins >= 14, `hard won ${hardWins}/20`);
});

/* ---------- Poker ---------- */

test("the poker bot always plays a legal action and never reads the deck or the opponent's cards", () => {
  for (const level of ["easy", "medium", "hard"]) {
    const random = seeded(8);
    // A fixed seed keeps the deal (and so the number of actions) the same on every run.
    const pos = poker.replay([], { seed: "00".repeat(32) });
    let actions = 0;
    while (!poker.ending(pos) && actions < 400) {
      const color = pos.toAct;
      const other = color === "w" ? "b" : "w";
      const blind = {
        ...pos,
        get deck() { throw new Error("read the deck"); },
        hole: { [color]: pos.hole[color], get [other]() { throw new Error("read the opponent's cards"); } },
      };
      const choice = pokerBot.choose(poker, blind, { color, level, random });
      assert.ok(poker.play(pos, choice), `${level}: illegal '${choice}'`);
      actions++;
    }
    assert.ok(actions > 10);
  }
});

test("the poker bot folds junk to a big bet and calls with a strong hand", () => {
  const random = seeded(6);
  const base = poker.replay([], poker.setup());
  const setup = (hole, board) => ({
    ...base, hole: { w: hole, b: ["2c", "7d"] }, board, street: "river", toAct: "w",
    bet: { w: 0, b: 400 }, put: { w: 200, b: 600 }, stacks: { w: 800, b: 400 },
  });
  assert.equal(pokerBot.choose(poker, setup(["2h", "3s"], ["Ks", "Kd", "9h", "9c", "Qs"]), { color: "w", level: "hard", random }), "fold");
  assert.match(pokerBot.choose(poker, setup(["Ah", "As"], ["Ac", "Ad", "9h", "9c", "Qs"]), { color: "w", level: "hard", random }), /^(call|raise \d+)$/);
});

/* ---------- Congklak ---------- */

test("the Congklak bot plays a whole game without changing the live position", () => {
  for (const level of ["easy", "medium", "hard"]) {
    const pos = congklak.replay([]);
    const random = seeded(4);
    while (!congklak.ending(pos)) {
      const before = JSON.stringify(pos);
      const choice = congklakBot.choose(congklak, pos, { color: pos.turn, level, random });
      assert.equal(JSON.stringify(pos), before, `${level}: choose() changed the position`);
      assert.ok(congklak.play(pos, choice), `${level}: illegal '${choice}'`);
    }
    assert.equal(pos.stores.w + pos.stores.b, 98, `${level}: every seed ends in a store`);
  }
});

test("a harder Congklak bot beats an easier one from either side", () => {
  const play = (first, second) => {
    const pos = congklak.replay([]);
    const random = seeded(5);
    while (!congklak.ending(pos)) {
      const level = pos.turn === "w" ? first : second;
      congklak.play(pos, congklakBot.choose(congklak, pos, { color: pos.turn, level, random }));
    }
    return congklak.ending(pos).winner;
  };
  assert.equal(play("medium", "easy"), "w");
  assert.equal(play("easy", "medium"), "b");
});

/* ---------- Engine and API ---------- */

test("a room against a bot starts at once, and the bot answers inside the same request", async () => {
  const handler = createGameHandler({ store: new MemoryStore(), waitUntil: () => {} });
  const made = await call(handler, { body: { action: "create", game_type: "chess", white: "human", black: "bot", bot_level: "easy", color_pref: "white", visibility: "private" } });
  assert.equal(made.statusCode, 200, made.body);
  assert.equal(made.json.status, "playing");
  assert.equal(made.json.rated, false);
  assert.equal(made.json.seats.b.type, "bot");
  assert.equal(made.json.seats.b.bot_level, "easy");
  assert.equal(made.json.history.length, 0, "white is the human, so the bot waits");
  const moved = await call(handler, { query: { g: made.json.id }, body: { action: "move", seat_token: made.json.seat_tokens.w, move: "e4" } });
  assert.equal(moved.json.ok, true);
  assert.equal(moved.json.history.length, 2, "e4 and the bot's reply");
  assert.equal(moved.json.turn, "w");
});

test("a bot with the first move plays it when the room is created", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  for (const game_type of gameIds()) {
    const made = await call(handler, { body: { action: "create", game_type, white: "bot", black: "human", bot_level: "medium", visibility: "private", time_control: null } });
    assert.equal(made.statusCode, 200, `${game_type}: ${made.body}`);
    assert.equal(made.json.status, "playing");
    // Battleship's opening placement is secret, so look at the stored moves rather than the public history.
    assert.ok((await store.get(made.json.id)).moves.length > 0, `${game_type}: the bot made no first move`);
  }
});

test("nobody can move for a bot, offer it a draw, or seat two bots", async () => {
  const handler = createGameHandler({ store: new MemoryStore(), waitUntil: () => {} });
  const made = await call(handler, { body: { action: "create", white: "human", black: "bot", color_pref: "white", visibility: "private" } });
  const { id } = made.json;
  const token = made.json.seat_tokens.w;
  const draw = await call(handler, { query: { g: id }, body: { action: "offer_draw", seat_token: token } });
  assert.equal(draw.json.ok, false);
  assert.match(draw.json.error, /bot does not accept/);
  // The bot's seat has no token, so a guessed one cannot move for it.
  await call(handler, { query: { g: id }, body: { action: "move", seat_token: token, move: "e4" } });
  const forged = await call(handler, { query: { g: id }, body: { action: "move", agent: "Bot (medium)", seat_token: "x".repeat(64), move: "e5" } });
  assert.equal(forged.json.ok, false);
  const two = await call(handler, { body: { action: "create", white: "bot", black: "bot" } });
  assert.equal(two.statusCode, 400);
  const level = await call(handler, { body: { action: "create", white: "human", black: "bot", bot_level: "insane" } });
  assert.equal(level.statusCode, 400);
  assert.match(level.json.error, /bot_level/);
});

test("an AI agent can play the bot: the room waits for the agent, then the bot moves first", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const made = await call(handler, { body: { action: "create", game_type: "chess", white: "bot", black: "ai", bot_level: "easy", visibility: "private", rated: true } });
  assert.equal(made.json.status, "lobby");
  assert.equal(made.json.rated, false, "a bot room is never rated");
  const joined = await call(handler, { query: { g: made.json.id }, body: { action: "join", agent: "bot-test-agent" } });
  assert.equal(joined.json.ok, true, joined.body);
  const readied = await call(handler, { query: { g: made.json.id }, body: { action: "ready", agent: "bot-test-agent", seat_token: joined.json.seat_token } });
  assert.equal(readied.json.status, "playing");
  assert.equal(readied.json.history.length, 1, "the bot opened");
  assert.equal(readied.json.turn, "b");
});

test("a rematch keeps the bot, and keeps its level", async () => {
  const handler = createGameHandler({ store: new MemoryStore(), waitUntil: () => {} });
  const made = await call(handler, { body: { action: "create", white: "human", black: "bot", bot_level: "hard", color_pref: "white", visibility: "private" } });
  const { id } = made.json;
  let token = made.json.seat_tokens.w;
  await call(handler, { query: { g: id }, body: { action: "resign", seat_token: token } });
  for (const body of [{ keep_agents: true }, { white: "bot", black: "human" }, { white: "human", black: "bot" }]) {
    const again = await call(handler, { query: { g: id }, body: { action: "new", seat_token: token, ...body } });
    assert.equal(again.json.ok, true, JSON.stringify(again.json));
    // A human whose seat changes color is handed the token of the new seat.
    token = Object.values(again.json.seat_tokens || {})[0] || token;
    const bot = ["w", "b"].find((c) => again.json.seats[c].type === "bot");
    assert.ok(bot, JSON.stringify(body));
    assert.equal(again.json.seats[bot].bot_level, "hard");
    if (bot === "w") assert.equal(again.json.history.length, 1, "the bot opened the rematch");
  }
});

test("a game against a bot runs its clock for the human only", async () => {
  const handler = createGameHandler({ store: new MemoryStore(), waitUntil: () => {} });
  const made = await call(handler, { body: { action: "create", white: "human", black: "bot", bot_level: "easy", color_pref: "white", visibility: "private", time_control: { base_ms: 60000, inc_ms: 2000 } } });
  const moved = await call(handler, { query: { g: made.json.id }, body: { action: "move", seat_token: made.json.seat_tokens.w, move: "e4" } });
  assert.equal(moved.json.ok, true);
  assert.equal(moved.json.turn, "w");
  assert.ok(moved.json.clock.running);
  assert.ok(moved.json.clock.b_ms >= 60000, "the bot's reply earned its increment, not a deduction");
});

test("a bot that fails is replaced by a random legal move", () => {
  const bot = getBot("connect-four");
  const original = bot.choose;
  try {
    for (const broken of [() => { throw new Error("boom"); }, () => "Z9", () => null]) {
      bot.choose = broken;
      const s = E.create("human", "bot", { game_type: "connect-four", color_pref: "white" });
      assert.equal(s.status, "playing");
      const result = E.makeMove(s, { agent: undefined, seat_token: s.__issued_tokens.w, move: "D" });
      assert.equal(result.ok, true);
      assert.equal(s.moves.length, 2, "the human's move and a fallback reply");
    }
  } finally {
    bot.choose = original;
  }
});

test("the lobby says which games have a bot and at which levels", async () => {
  const out = await call(createLobbyHandler({ store: new MemoryStore() }), { method: "GET" });
  for (const type of out.json.game_types) {
    assert.deepEqual(type.bot, { levels: ["easy", "medium", "hard"], default_level: "medium" }, type.id);
  }
});

test("a recorded game against a bot can be replayed", async () => {
  const store = new MemoryStore();
  const handler = createGameHandler({ store, waitUntil: () => {} });
  const made = await call(handler, { body: { action: "create", white: "human", black: "bot", bot_level: "easy", color_pref: "white", visibility: "private", record_history: true } });
  const { id } = made.json;
  const token = made.json.seat_tokens.w;
  await call(handler, { query: { g: id }, body: { action: "move", seat_token: token, move: "e4" } });
  await call(handler, { query: { g: id }, body: { action: "resign", seat_token: token } });
  const replay = await call(handler, { method: "GET", query: { g: id, replay: "1" } });
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.json.plies, 2);
  assert.equal(replay.json.frames[0].seats.b.type, "bot");
});
