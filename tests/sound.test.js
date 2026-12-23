const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { getGame } = require("../api/_games");

const read = (file) => fs.readFileSync(path.join(__dirname, "../public", file), "utf8");
const IDS = ["chess", "poker", "ultimate-tic-tac-toe", "battleship", "connect-four", "congklak"];

/* Load sound.js and the board renderers the way the play page does, without a DOM. */
const renderers = new Map();
const context = {
  setTimeout: () => 0,
  document: { getElementById: () => null, addEventListener: () => {} },
  localStorage: { getItem: () => null, setItem: () => {} },
  Arena: {
    registerGame: (game) => renderers.set(game.id, game),
    seatName: (S, seat) => S.seat_names[seat],
  },
};
context.window = context;
vm.createContext(context);
vm.runInContext(read("sound.js"), context);
for (const id of IDS) vm.runInContext(read(`games/${id}.js`), context);
const { cuesFor, CUES } = context.Sfx;

const seat = { open: false };
function state(id, moves, extra = {}, setup = undefined) {
  const game = getGame(id);
  const pos = game.replay(moves, setup);
  const history = game.history ? game.history(pos) : moves.slice();
  const end = game.ending(pos, moves);
  return {
    rev: moves.length, status: end ? "finished" : "playing", game_over: !!end, result: end?.result || null,
    seat_names: game.seats, seats: { w: seat, b: seat }, turn: game.turn(pos),
    ply: history.length, history, ...game.view(pos, moves, []), ...extra,
  };
}
/* The cue names for playing moves[from..] in one update. */
function heard(id, moves, { from = moves.length - 1, mine, setup } = {}) {
  const cues = cuesFor(state(id, moves.slice(0, from), {}, setup), state(id, moves, {}, setup), renderers.get(id), mine);
  for (const [cue, delay = 0] of cues) {
    assert.ok(CUES[cue], `unknown cue ${cue}`);
    assert.ok(delay >= 0);
  }
  return Array.from(cues, ([cue]) => cue);
}

test("chess: moves, captures, castling, checks and mate", () => {
  assert.deepEqual(heard("chess", ["e4"]), ["move"]);
  assert.deepEqual(heard("chess", ["e4", "d5", "exd5"]), ["capture"]);
  assert.deepEqual(heard("chess", ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O"]), ["castle"]);
  assert.deepEqual(heard("chess", ["e4", "d5"], { from: 0 }), ["move", "move"]);
  const mate = ["f3", "e5", "g4", "Qh4#"];
  assert.deepEqual(heard("chess", mate), ["move", "check", "win"]);
  assert.deepEqual(heard("chess", mate, { mine: (c) => c === "b" }), ["move", "check", "win"]);
  assert.deepEqual(heard("chess", mate, { mine: (c) => c === "w" }), ["move", "check", "lose"]);
});

test("ultimate tic-tac-toe: X, O and a won small board", () => {
  assert.deepEqual(heard("ultimate-tic-tac-toe", ["4-4"]), ["markX"]);
  assert.deepEqual(heard("ultimate-tic-tac-toe", ["4-4", "4-0"]), ["markO"]);
  assert.deepEqual(heard("ultimate-tic-tac-toe", ["0-1", "1-0", "0-2", "2-0", "0-0"]), ["markX", "line"]);
});

test("connect four: the disc falls as far as its column is empty", () => {
  const cues = cuesFor(state("connect-four", ["D"]), state("connect-four", ["D", "D"]), renderers.get("connect-four"));
  assert.equal(cues[0][0], "drop");
  assert.equal(cues[0][2], 5);
  assert.deepEqual(heard("connect-four", ["A", "B", "A", "B", "A", "B", "A"]), ["drop", "win"]);
});

test("battleship: placing, missing, hitting and sinking", () => {
  const fleet = getGame("battleship").FLEET;
  const place = fleet.flatMap(({ code, length }, i) => {
    const move = `P:${code}:A${i + 1}:${"ABCDEFGHIJ"[length - 1]}${i + 1}`;
    return [move, move];
  });
  assert.deepEqual(heard("battleship", place.slice(0, 1)), ["place"]);
  assert.deepEqual(heard("battleship", place.slice(0, 2), { from: 0 }), ["place"]);
  assert.deepEqual(heard("battleship", place), ["place"]);
  assert.deepEqual(heard("battleship", [...place, "S:J10"]), ["shell", "splash"]);
  assert.deepEqual(heard("battleship", [...place, "S:A1"]), ["shell", "hit"]);
  const last = fleet.findIndex(({ length }) => length === 2);
  assert.ok(last >= 0);
  const row = last + 1;
  assert.deepEqual(heard("battleship", [...place, `S:A${row}`, "S:J10", `S:B${row}`]), ["shell", "sunk"]);
});

test("congklak: sowing, the store and a bot's reply", () => {
  assert.deepEqual(heard("congklak", ["1"]), ["sow", "store"]);
  assert.deepEqual(heard("congklak", ["2", "1"], { from: 0 }).slice(0, 2), ["sow", "sow"]);
});

test("poker: actions, streets, the pot and the next deal", () => {
  const setup = { seed: "ab".repeat(32) };
  assert.deepEqual(heard("poker", ["raise 40"], { setup }).slice(0, 1), ["chips"]);
  assert.deepEqual(heard("poker", ["call", "check"], { setup }), ["knock", "card", "card", "card"]);
  assert.deepEqual(heard("poker", ["fold"], { setup }), ["fold", "pot", "card", "card", "card", "card"]);
  // The button changes hands, so Player 2 opens the second hand: that call comes after the deal.
  assert.deepEqual(heard("poker", ["fold", "call"], { from: 0, setup }),
    ["fold", "pot", "card", "card", "card", "card", "chips"]);
  const allIn = heard("poker", ["allin", "call"], { setup });
  assert.deepEqual(allIn.slice(0, 7), ["chips", "card", "card", "card", "card", "card", "pot"]);
});

test("start, rematch, resignation, draw offers and stepping back", () => {
  const chess = renderers.get("chess");
  const first = state("chess", []);
  const names = (...args) => Array.from(cuesFor(...args), ([cue]) => cue);
  assert.deepEqual(names(null, first, chess), []);
  assert.deepEqual(names({ ...first, status: "lobby" }, { ...first }, chess), ["start"]);
  const moved = state("chess", ["e4"]);
  assert.deepEqual(names(moved, first, chess), []);
  assert.deepEqual(names(moved, { ...first, rev: 9 }, chess), ["start"]);
  const resigned = { ...moved, rev: 2, status: "finished", game_over: true, result: "White resigned. Black wins." };
  assert.deepEqual(names(moved, resigned, chess, (c) => c === "w"), ["lose"]);
  assert.deepEqual(names(moved, resigned, chess, (c) => c === "b"), ["win"]);
  assert.deepEqual(names(moved, { ...resigned, result: "Draw by agreement." }, chess), ["draw"]);
  const offer = { ...moved, rev: 2, draw_offer: { from: "w", to: "b" } };
  assert.deepEqual(names(moved, offer, chess, (c) => c === "b"), ["notify"]);
  assert.deepEqual(names(moved, offer, chess, (c) => c === "w"), []);
});
