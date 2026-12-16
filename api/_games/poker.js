/* Heads-up No-Limit Texas Hold'em: a freezeout match of many hands between the two seats.
 *
 * Each player starts with STACK chips; blinds rise every HANDS_PER_LEVEL hands so the match ends.
 * Every hand's deck is shuffled from a secret seed kept in state.setup, which never leaves the
 * server, so the position can be replayed from the stored actions alone. A seat sees its own hole
 * cards only in views made for it (see view() and the engine's viewers); both hands are shown to
 * everyone once a hand reaches showdown. See ./index.js for the game module interface.
 *
 * Moves are stored as "fold", "check", "call", "bet N" or "raise N", where N is the total the
 * player has put in on this betting round after the move (so "raise 60" means raise to 60). */
const crypto = require("crypto");

const SEATS = { w: "Player 1", b: "Player 2" };
const STACK = 1000;
const HANDS_PER_LEVEL = 10;
const BLINDS = [[10, 20], [15, 30], [25, 50], [50, 100], [75, 150], [100, 200], [150, 300], [200, 400], [300, 600], [500, 1000]];
const RANKS = "23456789TJQKA";
const DECK = [..."shdc"].flatMap((suit) => [...RANKS].map((rank) => rank + suit));
const STREET_CARDS = { flop: 3, turn: 4, river: 5 };
const NEXT_STREET = { preflop: "flop", flop: "turn", turn: "river" };
const RANK_NAME = { 2: "Two", 3: "Three", 4: "Four", 5: "Five", 6: "Six", 7: "Seven", 8: "Eight", 9: "Nine", 10: "Ten", 11: "Jack", 12: "Queen", 13: "King", 14: "Ace" };
const RANK_PLURAL = { 2: "Twos", 3: "Threes", 4: "Fours", 5: "Fives", 6: "Sixes", 7: "Sevens", 8: "Eights", 9: "Nines", 10: "Tens", 11: "Jacks", 12: "Queens", 13: "Kings", 14: "Aces" };

const other = (seat) => (seat === "w" ? "b" : "w");

function blindsFor(hand) {
  const level = Math.floor((hand - 1) / HANDS_PER_LEVEL);
  if (level < BLINDS.length) return { level: level + 1, sb: BLINDS[level][0], bb: BLINDS[level][1] };
  // Past the table, keep doubling.
  const factor = 2 ** (level - BLINDS.length + 1);
  const [sb, bb] = BLINDS[BLINDS.length - 1];
  return { level: level + 1, sb: sb * factor, bb: bb * factor };
}

/* An unbiased shuffle of hand n, driven by HMAC-SHA256 of the secret seed. */
function shuffled(seed, hand) {
  let block = 0, bytes = Buffer.alloc(0), offset = 0;
  const next32 = () => {
    if (offset + 4 > bytes.length) {
      bytes = crypto.createHmac("sha256", seed).update(`hand:${hand}:${block++}`).digest();
      offset = 0;
    }
    const value = bytes.readUInt32BE(offset);
    offset += 4;
    return value;
  };
  const below = (n) => {
    const limit = Math.floor(0x100000000 / n) * n;
    for (;;) {
      const value = next32();
      if (value < limit) return value % n;
    }
  };
  const deck = DECK.slice();
  for (let i = deck.length - 1; i > 0; i--) {
    const j = below(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/* ---------- Hand evaluation ---------- */

const rankValue = (card) => RANKS.indexOf(card[0]) + 2;

/* Five cards -> [category, ...tie-breaking ranks]; a higher array wins. Categories: 8 straight flush,
 * 7 four of a kind, 6 full house, 5 flush, 4 straight, 3 three of a kind, 2 two pair, 1 pair, 0 high card. */
function scoreFive(cards) {
  const values = cards.map(rankValue).sort((a, b) => b - a);
  const flush = cards.every((card) => card[1] === cards[0][1]);
  let straight = 0;
  if (new Set(values).size === 5) {
    if (values[0] - values[4] === 4) straight = values[0];
    else if (values.join() === "14,5,4,3,2") straight = 5; // the wheel: A-2-3-4-5
  }
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  const groups = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const ranks = groups.map(([value]) => value);
  const shape = groups.map(([, count]) => count).join("");
  if (straight && flush) return [8, straight];
  if (shape === "41") return [7, ...ranks];
  if (shape === "32") return [6, ...ranks];
  if (flush) return [5, ...values];
  if (straight) return [4, straight];
  if (shape === "311") return [3, ...ranks];
  if (shape === "221") return [2, ...ranks];
  if (shape === "2111") return [1, ...ranks];
  return [0, ...values];
}

function compareScores(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

function handName([category, a, b]) {
  switch (category) {
    case 8: return a === 14 ? "Royal flush" : `Straight flush, ${RANK_NAME[a]} high`;
    case 7: return `Four of a kind, ${RANK_PLURAL[a]}`;
    case 6: return `Full house, ${RANK_PLURAL[a]} over ${RANK_PLURAL[b]}`;
    case 5: return `Flush, ${RANK_NAME[a]} high`;
    case 4: return `Straight, ${RANK_NAME[a]} high`;
    case 3: return `Three of a kind, ${RANK_PLURAL[a]}`;
    case 2: return `Two pair, ${RANK_PLURAL[a]} and ${RANK_PLURAL[b]}`;
    case 1: return `Pair of ${RANK_PLURAL[a]}`;
    default: return `High card, ${RANK_NAME[a]}`;
  }
}

function fives(cards, start = 0, pick = [], out = []) {
  if (pick.length === 5) out.push(pick.slice());
  else for (let i = start; i < cards.length; i++) {
    pick.push(cards[i]);
    fives(cards, i + 1, pick, out);
    pick.pop();
  }
  return out;
}

/* The best five of five to seven cards: { score, cards, name }. */
function bestHand(cards) {
  let best = null;
  for (const five of fives(cards)) {
    const score = scoreFive(five);
    if (!best || compareScores(score, best.score) > 0) best = { score, cards: five };
  }
  return { ...best, name: handName(best.score) };
}

/* ---------- Betting ---------- */

const maxBet = (pos) => Math.max(pos.bet.w, pos.bet.b);

function commit(pos, seat, amount) {
  const paid = Math.min(amount, pos.stacks[seat]);
  pos.stacks[seat] -= paid;
  pos.bet[seat] += paid;
  pos.put[seat] += paid;
  return paid;
}

/* A seat must act while it has chips and either faces a bet or has not acted against a live opponent. */
function needsAction(pos, seat) {
  if (pos.stacks[seat] === 0) return false;
  if (pos.bet[seat] < maxBet(pos)) return true;
  return !pos.acted[seat] && pos.stacks[other(seat)] > 0;
}

function newHand(pos) {
  const hand = pos.hand + 1;
  const { level, sb, bb } = blindsFor(hand);
  const button = hand % 2 ? "w" : "b";
  const deck = pos.decks?.[hand - 1] || shuffled(pos.seed, hand);
  Object.assign(pos, {
    hand, level, sb, bb, button, deck,
    street: "preflop",
    board: [],
    hole: { w: [deck[0], deck[2]], b: [deck[1], deck[3]] },
    bet: { w: 0, b: 0 },
    put: { w: 0, b: 0 },
    acted: { w: false, b: false },
    minRaise: bb,
    events: [],
  });
  // Heads-up, the button posts the small blind and acts first before the flop.
  pos.events.push({ type: "blind", seat: button, amount: commit(pos, button, sb), blind: "small" });
  pos.events.push({ type: "blind", seat: other(button), amount: commit(pos, other(button), bb), blind: "big" });
  pos.toAct = button;
}

function dealTo(pos, street) {
  pos.street = street;
  pos.board = pos.deck.slice(4, 4 + STREET_CARDS[street]);
  pos.events.push({ type: "street", street, cards: pos.board.slice() });
}

/* Pay the pot: a player gets back what the other could not match, the rest goes to the winner(s). */
function finishHand(pos, winners, reason) {
  const matched = Math.min(pos.put.w, pos.put.b);
  const won = { w: pos.put.w - matched, b: pos.put.b - matched };
  if (winners.length === 2) {
    won.w += matched;
    won.b += matched;
  } else {
    won[winners[0]] += 2 * matched;
  }
  pos.stacks.w += won.w;
  pos.stacks.b += won.b;
  const showdown = reason === "showdown";
  const hands = showdown ? { w: bestHand([...pos.hole.w, ...pos.board]), b: bestHand([...pos.hole.b, ...pos.board]) } : null;
  pos.last = {
    hand: pos.hand,
    button: pos.button,
    blinds: { small: pos.sb, big: pos.bb },
    reason,
    winners,
    pot: pos.put.w + pos.put.b,
    won,
    board: pos.board.slice(),
    shown: showdown ? { w: pos.hole.w.slice(), b: pos.hole.b.slice() } : null,
    hands: showdown ? { w: hands.w.name, b: hands.b.name } : null,
    best: showdown ? { w: hands.w.cards, b: hands.b.cards } : null,
    events: pos.events,
  };
  if (pos.stacks.w === 0 || pos.stacks.b === 0) {
    pos.over = { winner: pos.stacks.w === 0 ? "b" : "w" };
    pos.toAct = null;
    return;
  }
  newHand(pos);
}

function showdown(pos) {
  while (pos.board.length < 5) dealTo(pos, NEXT_STREET[pos.street]);
  const w = bestHand([...pos.hole.w, ...pos.board]);
  const b = bestHand([...pos.hole.b, ...pos.board]);
  const diff = compareScores(w.score, b.score);
  finishHand(pos, diff > 0 ? ["w"] : diff < 0 ? ["b"] : ["w", "b"], "showdown");
}

/* Move the game forward until a seat has to act or the match is over: close betting rounds, deal
 * streets, run out the board when someone is all in, and start the next hand. */
function settle(pos) {
  while (!pos.over) {
    if (needsAction(pos, pos.toAct)) return;
    if (needsAction(pos, other(pos.toAct))) {
      pos.toAct = other(pos.toAct);
      return;
    }
    const allIn = pos.stacks.w === 0 || pos.stacks.b === 0;
    if (pos.street === "river" || allIn) {
      showdown(pos);
      continue;
    }
    dealTo(pos, NEXT_STREET[pos.street]);
    pos.bet = { w: 0, b: 0 };
    pos.acted = { w: false, b: false };
    pos.minRaise = pos.bb;
    pos.toAct = other(pos.button);
  }
}

/* What the seat to act may do. bet/raise carry the allowed range of the new total for this round. */
function legal(pos) {
  if (pos.over || !pos.toAct) return [];
  const seat = pos.toAct;
  const stack = pos.stacks[seat];
  const toCall = maxBet(pos) - pos.bet[seat];
  const out = toCall > 0
    ? [{ action: "fold" }, { action: "call", amount: Math.min(toCall, stack) }]
    : [{ action: "check" }];
  if (stack > toCall && pos.stacks[other(seat)] > 0) {
    const top = pos.bet[seat] + stack;
    const opening = maxBet(pos) === 0;
    // An all-in for less than a full raise is always allowed.
    out.push({ action: opening ? "bet" : "raise", min: Math.min(top, opening ? pos.bb : maxBet(pos) + pos.minRaise), max: top });
  }
  return out;
}

function play(pos, input) {
  if (pos.over) return null;
  const text = String(input).trim().toLowerCase().replace(/\s+/g, " ");
  const m = /^(?:(fold|check|call)|(all ?-?in)|(bet|raise)(?: to)? (\d{1,9}))$/.exec(text);
  if (!m) return null;
  const options = legal(pos);
  const find = (action) => options.find((o) => o.action === action);
  const wager = find("bet") || find("raise");
  let move;
  if (m[1]) {
    if (!find(m[1])) return null;
    move = m[1];
  } else if (m[2]) {
    if (wager) move = `${wager.action} ${wager.max}`;
    else if (find("call")) move = "call";
    else return null;
  } else {
    // "bet" and "raise" mean the same thing here: the new total for this round.
    const amount = Number(m[4]);
    if (!wager || amount < wager.min || amount > wager.max) return null;
    move = `${wager.action} ${amount}`;
  }

  const seat = pos.toAct;
  const [kind, total] = move.split(" ");
  const before = maxBet(pos);
  pos.history.push(`${seat === "w" ? "P1" : "P2"} ${move}`);
  pos.lastAction = { seat, action: kind, amount: null };
  if (kind === "fold") {
    pos.events.push({ type: "action", seat, action: "fold" });
    finishHand(pos, [other(seat)], "fold");
    settle(pos);
    return move;
  }
  if (kind === "call") pos.lastAction.amount = commit(pos, seat, before - pos.bet[seat]);
  if (kind === "bet" || kind === "raise") {
    const target = Number(total);
    commit(pos, seat, target - pos.bet[seat]);
    if (target - before >= pos.minRaise) pos.minRaise = target - before;
    pos.acted[other(seat)] = false;
    pos.lastAction.amount = target;
  }
  pos.acted[seat] = true;
  pos.events.push({ type: "action", seat, action: kind, amount: pos.lastAction.amount, all_in: pos.stacks[seat] === 0 });
  settle(pos);
  return move;
}

function replay(moves, setup) {
  if (!setup?.seed && !setup?.decks) throw new Error("This poker game has no deck seed.");
  const pos = {
    seed: setup.seed || "",
    decks: setup.decks || null, // fixed decks, only ever set by tests
    hand: 0,
    stacks: { w: STACK, b: STACK },
    over: null,
    last: null,
    history: [],
    lastAction: null,
  };
  newHand(pos);
  settle(pos);
  for (const move of moves) {
    if (!play(pos, move)) throw new Error(`Stored poker move '${move}' is not legal.`);
  }
  return pos;
}

const cardText = (cards) => (cards && cards.length ? cards.join(" ") : "-");

module.exports = {
  id: "poker",
  name: "Poker",
  seats: SEATS,
  rated: true,
  icon: '<circle cx="12" cy="12" r="8.6"/><circle cx="12" cy="12" r="5"/><path d="M12 3.4V7M12 17v3.6M3.4 12H7M17 12h3.6M5.9 5.9l2.5 2.5M15.6 15.6l2.5 2.5M5.9 18.1l2.5-2.5M15.6 8.4l2.5-2.5"/>',
  // A match can end on the first hand (all in and call), and that still counts.
  minRatedMoves: 2,
  draws: false,
  defaultTimeControl: { base_ms: 900000, inc_ms: 10000 },
  moveHelp: "fold, check, call, bet N or raise N (N is your new total for this betting round), or allin",
  moveExample: "call",

  setup: () => ({ seed: crypto.randomBytes(32).toString("hex") }),
  replay,
  turn: (pos) => pos.toAct || "w",
  play,

  ending(pos) {
    if (!pos.over) return null;
    const winner = pos.over.winner;
    return { winner, result: `${SEATS[winner]} wins the match. ${SEATS[other(winner)]} is out of chips.` };
  },

  history: (pos) => pos.history.slice(),
  legalMoves: legal,
  // Hand strength, for bots that estimate their winning chances.
  bestHand,
  compareScores,
  moveNames: (pos) => legal(pos).map((o) => (o.min !== undefined ? `${o.action} ${o.min}-${o.max}` : o.action)),

  /* viewers: the seats whose own hole cards this view may show. */
  view(pos, moves, viewers = []) {
    const live = !pos.over;
    const hole = (seat) => (live && viewers.includes(seat) ? pos.hole[seat].slice() : null);
    return {
      hand_number: pos.hand,
      blinds: { small: pos.sb, big: pos.bb, level: pos.level, hands_per_level: HANDS_PER_LEVEL },
      button: pos.button,
      street: live ? pos.street : "over",
      board: live ? pos.board.slice() : [],
      pot: live ? pos.put.w + pos.put.b : 0,
      stacks: { ...pos.stacks },
      bets: live ? { ...pos.bet } : { w: 0, b: 0 },
      to_call: live && pos.toAct ? maxBet(pos) - pos.bet[pos.toAct] : 0,
      hole_cards: { w: hole("w"), b: hole("b") },
      hand_log: live ? pos.events.slice() : [],
      last_hand: pos.last ? { ...pos.last, events: pos.last.events.slice() } : null,
      last_move: pos.lastAction ? { action: pos.lastAction.action, amount: pos.lastAction.amount, color: pos.lastAction.seat } : null,
    };
  },

  describe(v) {
    const N = v.seat_names;
    const lines = [];
    if (v.street !== "over") {
      lines.push(`Hand ${v.hand_number} · blinds ${v.blinds.small}/${v.blinds.big} (level ${v.blinds.level}) · button: ${N[v.button]}`);
      lines.push(`Street: ${v.street} · Board: ${cardText(v.board)} · Pot: ${v.pot}`);
      lines.push(`Stacks: ${N.w} ${v.stacks.w} (bet ${v.bets.w}), ${N.b} ${v.stacks.b} (bet ${v.bets.b})`);
      for (const seat of ["w", "b"]) {
        if (v.hole_cards[seat]) lines.push(`Your cards (${N[seat]}): ${cardText(v.hole_cards[seat])}`);
      }
      if (!v.hole_cards.w && !v.hole_cards.b) lines.push("Your cards: hidden. Send your seat_token (header X-Seat-Token) to see them.");
      lines.push(`To act: ${N[v.turn]}, to call ${v.to_call}`);
    }
    const last = v.last_hand;
    if (last) {
      const who = last.winners.length === 2 ? "split the pot" : `${N[last.winners[0]]} won ${last.won[last.winners[0]]}`;
      const how = last.reason === "fold" ? "after a fold" : `at showdown: ${N.w} ${cardText(last.shown.w)} (${last.hands.w}), ${N.b} ${cardText(last.shown.b)} (${last.hands.b}), board ${cardText(last.board)}`;
      lines.push(`Last hand (${last.hand}): ${who} ${how}.`);
    }
    lines.push("Cards are rank + suit: A K Q J T 9..2 and s h d c (As = ace of spades).");
    return lines;
  },

  // Exposed for tests.
  bestHand,
  compareScores,
  shuffled,
};
