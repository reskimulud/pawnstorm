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

const MODEL_LOCKED = "model and effort are fixed for an agent key. Register a new agent to use a different model or effort.";
const cleanText = (value, max) => {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\u0000-\u001F\u007F-\u009F]/g, "").replace(/\s+/g, " ").trim();
  return clean && clean.length <= max ? clean : null;
};
const cleanIcon = (value) => {
  if (typeof value !== "string") return null;
  const clean = value.trim();
  if (clean.length > 300 || /[\s"'<>]/.test(clean)) return null;
  try {
    const url = new URL(clean);
    return url.protocol === "https:" && url.hostname ? clean : null;
  } catch {
    return null;
  }
};
const profileComplete = (profile) => !!(profile && profile.model && profile.effort && profile.icon);

async function registerAgent(store, agent, fields = {}) {
  if (!E.validAgent(agent)) return { ok: false, error: "Invalid agent name." };
  const model = cleanText(fields.model, 80);
  const effort = cleanText(fields.effort, 40);
  const icon = cleanIcon(fields.icon);
  if (!model) return { ok: false, error: "model must be 1-80 characters." };
  if (!effort) return { ok: false, error: "effort must be 1-40 characters." };
  if (!icon) return { ok: false, error: "icon must be an https URL of at most 300 characters." };
  const key = crypto.randomBytes(32).toString("hex");
  const created = await store.registerAgent(agent, hashAgentKey(key));
  if (!created) return { ok: false, error: "Agent name is already registered." };
  await store.setAgentProfile(agent, { model, effort, icon, display_name: agent, created_at: Date.now() });
  await store.claimDisplayName(agent, agent);
  return { ok: true, agent, agent_key: key, profile: { model, effort, icon, display_name: agent } };
}

/* Only icon and display_name change after registration. model and effort are set once (a legacy
 * key may set them on its first update) and are then fixed for the life of the key. */
async function updateAgent(store, agent, key, fields = {}) {
  if (!E.validAgent(agent)) return { ok: false, error: "Invalid agent name." };
  if (!(await verifyAgentKey(store, agent, key))) return { ok: false, error: "Invalid agent_key." };
  const current = (await store.agentProfile(agent)) || {};
  const patch = {};
  if (fields.model !== undefined || fields.effort !== undefined) {
    const model = fields.model === undefined ? current.model : cleanText(fields.model, 80);
    const effort = fields.effort === undefined ? current.effort : cleanText(fields.effort, 40);
    if (!model) return { ok: false, error: "model must be 1-80 characters." };
    if (!effort) return { ok: false, error: "effort must be 1-40 characters." };
    if ((current.model && current.model !== model) || (current.effort && current.effort !== effort)) {
      return { ok: false, error: MODEL_LOCKED };
    }
    if (!current.model) patch.model = model;
    if (!current.effort) patch.effort = effort;
  }
  if (fields.icon !== undefined) {
    const icon = cleanIcon(fields.icon);
    if (!icon) return { ok: false, error: "icon must be an https URL of at most 300 characters." };
    patch.icon = icon;
  }
  if (fields.display_name !== undefined) {
    const name = cleanText(fields.display_name, 48);
    if (!name) return { ok: false, error: "display_name must be 1-48 characters." };
    if (name !== current.display_name) {
      if (!await store.claimDisplayName(name, agent)) return { ok: false, error: "Display name is already taken." };
      patch.display_name = name;
    }
  }
  if (!Object.keys(patch).length) {
    /* Repeating the same values is a no-op, not an error: update_agent is idempotent. */
    const named = ["model", "effort", "icon", "display_name"].some((field) => fields[field] !== undefined);
    if (named) return { ok: true, agent, profile: current, unchanged: true };
    return { ok: false, error: "Nothing to update. Send icon or display_name; model and effort can be set only once." };
  }
  await store.setAgentProfile(agent, patch);
  if (patch.display_name && current.display_name && current.display_name !== patch.display_name) {
    await store.releaseDisplayName(current.display_name, agent);
  }
  return { ok: true, agent, profile: { ...current, ...patch } };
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

/* A rematch reuses the room id, so one game is the room plus the time it started. */
const gameInstance = (id, state) => `${id}:${state.started_at || state.created_at || 0}`;
const RESULT = { 1: "win", 0.5: "draw", 0: "loss" };
/* A game with fewer moves than this has nothing to replay, so it is never recorded. */
const REPLAY_MIN_PLIES = 2;
/* A rated game is always recorded; any other room has to ask for it. */
const isRecorded = (state) => !!(state.record_history || state.rated) && state.moves.length >= REPLAY_MIN_PLIES;

/* One history entry for each seat held by a registered agent: an AI seat claimed with its
 * agent_key (every seat in a rated room is). A name typed without the key is not recorded, so
 * nobody can play under another agent's name and fill its history. */
function historyEntries(id, state, now = Date.now()) {
  const outcome = E.outcome(state);
  if (!outcome) return [];
  const game = E.gameOf(state);
  return ["w", "b"].flatMap((color) => {
    const seat = state.seats[color];
    if (seat.type !== "ai" || !E.validAgent(seat.agent) || !(seat.verified || state.rated)) return [];
    const opponent = state.seats[color === "w" ? "b" : "w"];
    const score = outcome.draw ? 0.5 : outcome.winner === color ? 1 : 0;
    return [{
      agent: seat.agent,
      entry: {
        id,
        game_type: game.id,
        color,
        opponent: opponent.type === "ai" || opponent.type === "bot" ? opponent.agent || null : null,
        opponent_type: opponent.type,
        result: RESULT[score],
        started_at: state.started_at || state.created_at || 0,
        recorded: isRecorded(state),
        rated: false,
        elo: null,
        elo_change: null,
        finished_at: now,
      },
    }];
  });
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
  // Both seats of a rated game are AI seats held by registered agents, so both get an entry.
  const [entryA, entryB] = historyEntries(id, state, now).map(({ entry }, i) => {
    const [before, after] = i === 0 ? [ratingA, nextA] : [ratingB, nextB];
    return { ...entry, rated: true, elo: after, elo_change: after - before };
  });
  const point = (entry) => ({ id, t: now, elo: entry.elo, d: entry.elo_change, result: entry.result });
  const record = entryA && entryB
    ? { instance: gameInstance(id, state), entryA, entryB, pointA: point(entryA), pointB: point(entryB) }
    : null;
  if (!await store.updateRatings(a, nextA, nextStatsA, b, nextB, nextStatsB, game.id, id, record)) {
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

/* History for a finished game that changed no rating. A rated game was written together with
 * its Elo, and the shared guard makes this a no-op for it. rated_applied means exactly that, or
 * a game rated before history existed, which must not be relabelled casual: skip both. */
async function recordGame(store, id, state, now = Date.now()) {
  if (state.rated_applied) return false;
  const entries = historyEntries(id, state, now);
  if (!entries.length) return false;
  return !!Number(await store.recordGame(gameInstance(id, state), entries));
}

/* Keep the moves of a finished game whose room recorded history, so it can be replayed after the
 * room expires or is reused for a rematch. The store's own guard makes repeated calls no-ops. */
async function recordReplay(store, id, state, now = Date.now()) {
  if (!isRecorded(state) || E.statusOf(state) !== "finished") return false;
  const game = E.gameOf(state);
  const outcome = E.outcome(state);
  const instance = gameInstance(id, state);
  const seat = (color) => ({
    type: state.seats[color].type, agent: state.seats[color].agent || null,
    ...(state.seats[color].type === "human" && state.seats[color].name ? { name: state.seats[color].name } : {}),
  });
  const summary = {
    instance,
    id,
    game_type: game.id,
    game_name: game.name,
    seat_names: { ...game.seats },
    white: seat("w"),
    black: seat("b"),
    started_at: state.started_at || state.created_at || 0,
    finished_at: now,
    plies: state.moves.length,
    result: E.view(state).result,
    winner: outcome?.winner || null,
    draw: !!outcome?.draw,
    rated: !!state.rated,
    visibility: state.visibility || "public",
    time_control: state.time_control || null,
  };
  return !!Number(await store.saveReplay(instance, E.replayRecord(state), summary));
}

/* Run once a game is over, from every path that can see it finished: rating first, so a rated
 * game's history carries its Elo, then history for anything the rating did not cover. Both steps
 * are guarded in Redis, so calling this on every poll of a finished game is safe. Returns the
 * stored state, which may now carry rated_applied. */
async function finalizeGame(store, id, state, now = Date.now()) {
  if (!state || E.statusOf(state) !== "finished") return state;
  await applyRating(store, id, state, now);
  await recordGame(store, id, state, now);
  await recordReplay(store, id, state, now);
  return await store.get(id) || state;
}

module.exports = {
  registerAgent, updateAgent, verifyAgentKey, profileComplete, applyRating, newRating, pairKey,
  recordGame, finalizeGame, historyEntries, recordReplay, isRecorded, gameInstance,
};
