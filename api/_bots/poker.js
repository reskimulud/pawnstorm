/* Poker bot (heads-up Texas hold'em). Cards are hidden, so there is no tree to search. The bot
 * estimates its chance of winning by dealing the rest of the hand at random many times (Monte Carlo
 * equity) against a random opposing hand, then compares that with what the pot is asking of it:
 * it calls when the odds beat the price, raises with strong hands, and folds otherwise. Higher levels
 * draw more samples and mix in a few bluffs.
 *
 * It reads only its own hole cards, the board and the betting. The undealt part of the deck in the
 * position is never looked at. */
const RANKS = "23456789TJQKA";
const DECK = [..."shdc"].flatMap((suit) => [...RANKS].map((rank) => rank + suit));

const LEVELS = {
  // samples: hands dealt to estimate equity; slack: how far below the pot odds a call is still made.
  easy: { samples: 40, slack: 0.12, raiseAt: 0.85, raiseRate: 0.35, betAt: 0.8, bluff: 0 },
  medium: { samples: 200, slack: 0.02, raiseAt: 0.78, raiseRate: 0.6, betAt: 0.68, bluff: 0 },
  hard: { samples: 500, slack: 0, raiseAt: 0.72, raiseRate: 0.75, betAt: 0.62, bluff: 0.08 },
};

/* Chance of winning, counting a tie as half, against a random opposing hand. */
function equity(game, hole, board, samples, random) {
  const known = new Set([...hole, ...board]);
  const unseen = DECK.filter((card) => !known.has(card));
  const need = 2 + (5 - board.length);
  let score = 0;
  for (let i = 0; i < samples; i++) {
    // Partial shuffle: draw `need` distinct cards from the unseen ones.
    for (let k = 0; k < need; k++) {
      const j = k + Math.floor(random() * (unseen.length - k));
      [unseen[k], unseen[j]] = [unseen[j], unseen[k]];
    }
    const theirs = unseen.slice(0, 2);
    const runout = unseen.slice(2, need);
    const mine = game.bestHand([...hole, ...board, ...runout]).score;
    const other = game.bestHand([...theirs, ...board, ...runout]).score;
    const order = game.compareScores(mine, other);
    score += order > 0 ? 1 : order === 0 ? 0.5 : 0;
  }
  return score / samples;
}

function choose(game, pos, { color, level = "medium", random = Math.random } = {}) {
  const setting = LEVELS[level] || LEVELS.medium;
  const options = game.legalMoves(pos);
  if (!options.length) return null;
  const has = (action) => options.find((option) => option.action === action);
  const wager = has("bet") || has("raise");
  const facing = has("call");
  const mine = pos.hole[color];
  const top = Math.max(pos.bet.w, pos.bet.b);
  const toCall = facing ? facing.amount : 0;
  const pot = pos.put.w + pos.put.b;
  const eq = equity(game, mine, pos.board, setting.samples, random);

  /* A bet or raise to `fraction` of the pot, as a new total for this round. Close to all-in is all-in. */
  const sized = (fraction) => {
    if (!wager) return null;
    let amount = Math.round(top + fraction * (pot + toCall));
    amount = Math.max(wager.min, Math.min(wager.max, amount));
    if (amount >= wager.max * 0.7) amount = wager.max;
    return `${wager.action} ${amount}`;
  };

  if (facing) {
    const price = toCall / (pot + toCall);
    if (wager && eq >= setting.raiseAt && random() < setting.raiseRate) return sized(0.75);
    if (eq + setting.slack >= price) return "call";
    // A rare bluff-raise with a weak hand keeps a hard bot from being read as always honest.
    if (wager && setting.bluff && eq > 0.3 && random() < setting.bluff * 0.5) return sized(0.75);
    return "fold";
  }
  if (wager) {
    if (eq >= setting.betAt && random() < 0.85) return sized(eq > 0.85 ? 0.9 : 0.6);
    if (eq >= 0.55 && random() < 0.4 && setting.betAt < 0.7) return sized(0.4);
    if (eq < 0.45 && setting.bluff && random() < setting.bluff) return sized(0.5);
  }
  return "check";
}

module.exports = { choose, levels: Object.keys(LEVELS) };
