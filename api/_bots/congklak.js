/* Congklak bot: alpha-beta over the sowing moves. Nothing is hidden, a move has at most seven
 * choices, and an extra turn keeps the same side to move, so the search simply follows pos.turn.
 * The evaluation is the store difference plus a small credit for the seeds still in play, which
 * are the moves left. Any leftover seeds are swept at the end, so a decided game scores near WIN. */
const PITS = 7;
const WIN = 1e6;
const SEED = 100; // one seed in a store outweighs any number of seeds still in a pit

const LEVELS = {
  easy: { depth: 1, ms: 60, slip: 0.35 },
  medium: { depth: 3, ms: 250, slip: 0 },
  hard: { depth: 6, ms: 800, slip: 0 },
};

/* play() changes the position, so the search mutates copies and the live one is left alone. */
const clone = (pos) => ({
  pits: pos.pits.slice(),
  stores: { w: pos.stores.w, b: pos.stores.b },
  turn: pos.turn,
  done: false,
  winner: null,
  lastMove: null,
});

function seedsInPits(pos, seat) {
  const base = seat === "w" ? 0 : PITS;
  let total = 0;
  for (let i = 0; i < PITS; i++) total += pos.pits[base + i];
  return total;
}

/* From `me`'s side. */
function evaluate(pos, me) {
  const opp = me === "w" ? "b" : "w";
  return (pos.stores[me] - pos.stores[opp]) * SEED + seedsInPits(pos, me) - seedsInPits(pos, opp);
}

/* Plain minimax with alpha-beta: the side to move may be `me` twice in a row after an extra turn. */
function search(game, pos, depth, alpha, beta, me, deadline) {
  if (pos.done) return pos.winner === me ? WIN : pos.winner ? -WIN : 0;
  if (depth === 0 || Date.now() > deadline) return evaluate(pos, me);
  const mine = pos.turn === me;
  let best = mine ? -Infinity : Infinity;
  for (const move of game.moveNames(pos)) {
    const child = clone(pos);
    game.play(child, move);
    const score = search(game, child, depth - 1, alpha, beta, me, deadline);
    if (mine) {
      if (score > best) best = score;
      if (best > alpha) alpha = best;
    } else {
      if (score < best) best = score;
      if (best < beta) beta = best;
    }
    if (beta <= alpha) break;
  }
  return best;
}

function choose(game, pos, { color = pos.turn, level = "medium", random = Math.random } = {}) {
  const setting = LEVELS[level] || LEVELS.medium;
  if (pos.done) return null;
  const root = clone(pos);
  root.turn = color;
  const moves = game.moveNames(root);
  if (!moves.length) return null;

  const deadline = Date.now() + setting.ms;
  const scored = [];
  let alpha = -Infinity;
  for (const move of moves) {
    const child = clone(root);
    game.play(child, move);
    const score = search(game, child, setting.depth - 1, alpha, WIN, color, deadline);
    scored.push([score, move]);
    if (score > alpha) alpha = score;
  }
  // An easy bot sometimes sows at random, but never when the search has already decided the game.
  if (setting.slip && random() < setting.slip && !scored.some(([score]) => score >= WIN / 2)) {
    return moves[Math.floor(random() * moves.length)];
  }
  const top = Math.max(...scored.map(([score]) => score));
  const best = scored.filter(([score]) => score === top);
  return best[Math.floor(random() * best.length)][1];
}

module.exports = { choose, levels: Object.keys(LEVELS) };
