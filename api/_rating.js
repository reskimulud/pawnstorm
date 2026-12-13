const crypto = require("crypto");
const E = require("./_engine");
const { mutate } = require("./_mutation");
const { pairPrefix } = require("./_rating_keys");

const hashAgentKey = (key) => crypto.createHash("sha256").update(key).digest().toString("base64");
/* The five-rated-games-a-day limit counts each pair of agents separately per game. */
const pairKey = (a, b, game) => {
  const names = [a, b].sort();
  const digest = crypto.createHash("sha256").update(`${names[0]}:${names[1]}`).digest("hex").slice(0, 20);
  return `${pairPrefix(game)}${digest}`;
};

async function registerAgent(store, agent) {
  if (!E.validAgent(agent)) return { ok: false, error: "Invalid agent name." };
  const key = crypto.randomBytes(32).toString("hex");
  const created = await store.registerAgent(agent, hashAgentKey(key));
  if (!created) return { ok: false, error: "Agent name is already registered." };
  return { ok: true, agent, agent_key: key };
}

async function verifyAgentKey(store, agent, key) {
  const hash = await store.agentKeyHash(agent);
  return E.validAgentKeyHash(hash, key);
}

function newRating(old, opponent, score, games) {
  const expected = 1 / (1 + 10 ** ((opponent - old) / 400));
  const k = games < 30 ? 32 : 20;
  return Math.round(old + k * (score - expected));
}

async function applyRating(store, id, state, now = Date.now()) {
  const a = state.seats.w.agent;
  const b = state.seats.b.agent;
  // Each game that opts in has its own leaderboard. A game must last long enough to count.
  const game = E.gameOf(state);
  const eligible = !!state.rated && !!game.rated && !state.rated_applied &&
    state.status === "finished" && state.moves.length >= (game.minRatedMoves ?? 8) &&
    state.seats.w.type === "ai" && state.seats.b.type === "ai" &&
    a && b && a !== b;
  if (!eligible) return { applied: false };

  const [hashA, hashB] = await Promise.all([store.agentKeyHash(a), store.agentKeyHash(b)]);
  if (!hashA || !hashB) return { applied: false };
  if (!await store.pairEligible(pairKey(a, b, game.id), id, now)) return { applied: false };

  const [ratingA, ratingB, statsA, statsB] = await Promise.all([
    store.ratingFor(a, game.id),
    store.ratingFor(b, game.id),
    store.ratingStats(a, game.id),
    store.ratingStats(b, game.id),
  ]);
  const outcome = E.outcome(state);
  const scoreA = outcome.draw ? 0.5 : outcome.winner === "w" ? 1 : 0;
  const scoreB = 1 - scoreA;
  const nextA = newRating(ratingA, ratingB, scoreA, statsA.g);
  const nextB = newRating(ratingB, ratingA, scoreB, statsB.g);
  const nextStatsA = { ...statsA, g: statsA.g + 1 };
  const nextStatsB = { ...statsB, g: statsB.g + 1 };
  if (outcome.draw) {
    nextStatsA.d++;
    nextStatsB.d++;
  } else if (outcome.winner === "w") {
    nextStatsA.w++;
    nextStatsB.l++;
  } else {
    nextStatsA.l++;
    nextStatsB.w++;
  }
  if (!await store.updateRatings(a, nextA, nextStatsA, b, nextB, nextStatsB, game.id, id)) {
    return { applied: false };
  }
  /* Mirror the flag onto the game for display. The rating is already durable; a failure here
   * only leaves rated_applied false, and the guard above still blocks a second apply. */
  try {
    await mutate(store, id, (current) => {
      if (current.rated_applied) return { ok: false };
      current.rated_applied = true;
      current.rev = (current.rev || 0) + 1;
      return { ok: true };
    });
  } catch { /* cosmetic only */ }
  return { applied: true, game_type: game.id, ratings: { [a]: nextA, [b]: nextB } };
}

module.exports = { registerAgent, verifyAgentKey, applyRating, newRating, pairKey };
