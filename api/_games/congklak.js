/* Congklak (mancala): 2 rows of 7 pits, 7 seeds per pit (98 total), one store per seat.
 * Sow counterclockwise from pit 1-7 on your side. Last seed in your own store = extra turn.
 * Last seed in your own empty pit = capture the opposite pit's seeds plus your seed.
 * Game ends when a side starts a turn with no seeds; leftovers are swept to the
 * opponent's store and the most seeds wins (49-49 is a draw). */
const SEATS = { w: "Player 1", b: "Player 2" };
const PITS_PER_SIDE = 7;
const SEEDS_PER_PIT = 7;
const other = (seat) => (seat === "w" ? "b" : "w");

/* Sowing loop: w pits 0..6, w store, b pits 0..6, b store, then back to w pit 0.
 * Loop index: w pit i = i, w store = 7, b pit i = 8+i, b store = 15. */
const LOOP = (() => {
  const spots = [];
  for (let i = 0; i < PITS_PER_SIDE; i++) spots.push({ k: "pit", p: "w", i });
  spots.push({ k: "store", p: "w" });
  for (let i = 0; i < PITS_PER_SIDE; i++) spots.push({ k: "pit", p: "b", i });
  spots.push({ k: "store", p: "b" });
  return spots;
})();
const LOOP_LEN = LOOP.length; // 16

function freshPosition() {
  return {
    pits: Array(PITS_PER_SIDE * 2).fill(SEEDS_PER_PIT),
    stores: { w: 0, b: 0 },
    turn: "w",
    done: false,
    winner: null,
    lastMove: null,
  };
}

/* baseGi: first global pit index of a seat. */
function baseGi(seat) {
  return seat === "w" ? 0 : PITS_PER_SIDE;
}

/* Drop `seeds` starting just after `startGi`, moving along the sowing loop and
 * skipping the opponent's store. Mutates pos and returns the last drop spot. */
function sow(pos, player, startGi, seeds) {
  const skipStore = player === "w" ? 15 : 7; // loop index of the opponent's store
  let cur = startGi < PITS_PER_SIDE ? startGi : PITS_PER_SIDE + 1 + (startGi - PITS_PER_SIDE);
  let last = null;
  while (seeds > 0) {
    cur = (cur + 1) % LOOP_LEN;
    const spot = LOOP[cur];
    if (spot.k === "store" && cur === skipStore) continue;
    if (spot.k === "pit") {
      const g = spot.p === "w" ? spot.i : PITS_PER_SIDE + spot.i;
      pos.pits[g] += 1;
      last = { k: "pit", p: spot.p, gi: g };
    } else {
      pos.stores[spot.p] += 1;
      last = { k: "store", p: spot.p, gi: null };
    }
    seeds -= 1;
  }
  return last;
}

/* Terminal: the side to move has no seeds left. Sweep the opponent's remaining
 * pit seeds into the opponent's store, then decide by store count. */
function endGame(pos, emptySeat) {
  const opp = other(emptySeat);
  const obase = baseGi(opp);
  let swept = 0;
  for (let i = 0; i < PITS_PER_SIDE; i++) {
    swept += pos.pits[obase + i];
    pos.pits[obase + i] = 0;
  }
  pos.stores[opp] += swept;
  pos.done = true;
  const w = pos.stores.w;
  const b = pos.stores.b;
  if (w > b) {
    pos.winner = "w";
    pos.result = `${SEATS.w} collects more seeds and wins.`;
  } else if (b > w) {
    pos.winner = "b";
    pos.result = `${SEATS.b} collects more seeds and wins.`;
  } else {
    pos.winner = null;
    pos.result = "Draw: 49-49.";
  }
}

function sideEmpty(pos, seat) {
  const base = baseGi(seat);
  for (let i = 0; i < PITS_PER_SIDE; i++) if (pos.pits[base + i] > 0) return false;
  return true;
}

function play(pos, input) {
  if (pos.done) return null;
  const match = /^([1-7])$/.exec(String(input).trim());
  if (!match) return null;
  const pit = Number(match[1]) - 1; // 0-6 on the mover's own side
  const base = baseGi(pos.turn);
  const gi = base + pit;
  if (pos.pits[gi] <= 0) return null;
  const seeds = pos.pits[gi];
  pos.pits[gi] = 0;
  const last = sow(pos, pos.turn, gi, seeds);

  // Capture: last seed in an empty pit on your own side -> take the opposite pit
  // plus your seed.
  if (last.k === "pit" && last.p === pos.turn && pos.pits[last.gi] === 1) {
    const oppGi = last.gi < PITS_PER_SIDE ? last.gi + PITS_PER_SIDE : last.gi - PITS_PER_SIDE;
    const captured = 1 + pos.pits[oppGi];
    pos.pits[last.gi] = 0;
    pos.pits[oppGi] = 0;
    pos.stores[pos.turn] += captured;
  }

  const extraTurn = last.k === "store" && last.p === pos.turn;
  pos.lastMove = { pit: pit + 1, color: pos.turn, seeds };
  const sideToMove = extraTurn ? pos.turn : other(pos.turn);
  if (!extraTurn) pos.turn = sideToMove;

  if (sideEmpty(pos, sideToMove)) endGame(pos, sideToMove);
  return String(pit + 1);
}

function ending(pos) {
  if (!pos.done) return null;
  return { winner: pos.winner, result: pos.result };
}

function legalMoves(pos) {
  if (pos.done) return [];
  const base = baseGi(pos.turn);
  const choices = [];
  for (let i = 0; i < PITS_PER_SIDE; i++) {
    if (pos.pits[base + i] > 0) choices.push({ pit: i + 1 });
  }
  return choices;
}

const moveNames = (pos) => legalMoves(pos).map(({ pit }) => String(pit));

function view(pos) {
  return {
    pits: pos.pits.slice(),
    stores: { w: pos.stores.w, b: pos.stores.b },
    last_move: pos.lastMove ? { ...pos.lastMove } : null,
  };
}

function replay(moves) {
  const pos = freshPosition();
  for (const move of moves) {
    if (!play(pos, move)) throw new Error(`Stored Congklak move '${move}' is not legal.`);
  }
  return pos;
}

function describe(v) {
  const pits = v.pits || Array(PITS_PER_SIDE * 2).fill(SEEDS_PER_PIT);
  const stores = v.stores || { w: 0, b: 0 };
  const lines = [
    "Congklak: 2 rows of 7 pits, 7 seeds per pit (98 total), plus one store each.",
    "Sow counterclockwise from pit 1-7 on your side. Last seed in your store = extra turn.",
    "Last seed in your own empty pit = capture the opposite pit's seeds plus your seed.",
    "Game ends when you start a turn with no seeds; leftovers are swept to the opponent's store.",
    "Most seeds wins; 49-49 is a draw.",
    `To move: ${v.turn_name}.`,
    "",
    `${v.seat_names?.w || "Player 1"} store: ${stores.w}`,
    `  pits 1-7: ${pits.slice(0, PITS_PER_SIDE).join(" ")}`,
    `${v.seat_names?.b || "Player 2"} store: ${stores.b}`,
    `  pits 1-7: ${pits.slice(PITS_PER_SIDE, PITS_PER_SIDE * 2).join(" ")}`,
    "Move: a pit number 1-7 on your side.",
  ];
  return lines;
}

module.exports = {
  id: "congklak",
  name: "Congklak",
  seats: SEATS,
  rated: true,
  icon: '<rect x="1" y="1" width="22" height="22" rx="2"/><circle cx="3" cy="12" r="1.8"/><circle cx="8" cy="7" r="1"/><circle cx="11" cy="7" r="1"/><circle cx="14" cy="7" r="1"/><circle cx="17" cy="7" r="1"/><circle cx="8" cy="17" r="1"/><circle cx="11" cy="17" r="1"/><circle cx="14" cy="17" r="1"/><circle cx="17" cy="17" r="1"/><circle cx="21" cy="12" r="1.8"/>',
  moveHelp: "a pit number 1-7 on your side to sow counterclockwise",
  moveExample: "4",
  maxMoveLength: 1,
  draws: false,
  defaultTimeControl: { base_ms: 900000, inc_ms: 10000 },
  replay,
  turn: (pos) => pos.turn,
  play,
  ending,
  legalMoves,
  moveNames,
  view,
  describe,
};
