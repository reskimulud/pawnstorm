/* Upstash Redis over its REST API. No SDK, no dependency. */
const { eloKey, statsKey } = require("./_rating_keys");

/* The token may only reach its own provider. The configured URL is used for nothing but the
   database's name; each request URL is written out on the provider's domain in cmd(), so a mistyped
   or hostile KV_REST_API_URL cannot receive KV_REST_API_TOKEN, and redirects are refused. */
const KV_URL = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.(upstash\.io|kv\.vercel-storage\.com)\/?$/i;
function kvDatabase(raw) {
  const match = KV_URL.exec(String(raw || "").trim());
  return match ? { name: match[1].toLowerCase(), vercel: match[2].toLowerCase() !== "upstash.io" } : null;
}

const configuredUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const database = kvDatabase(configuredUrl);
const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
if (configuredUrl && !database) {
  console.error("Storage is off: KV_REST_API_URL must be https://<database>.upstash.io (or a Vercel KV *.kv.vercel-storage.com URL).");
}
const TTL = 604800; // 7 days
const LOBBY_TTL = 1800;
const CLOCK_GRACE_MS = 500;
const IDLE_FORFEIT_MS = 15 * 60 * 1000;

class StorageError extends Error {
  constructor(message, cause) {
    super(message, { cause });
    this.name = "StorageError";
  }
}

async function cmd(...args) {
  if (!database || !token) throw new StorageError("storage is not configured");
  const headers = { Authorization: `Bearer ${token}` };
  const body = JSON.stringify(args);
  try {
    // The provider's domain is part of each call, so where the token goes can be read from the code.
    const r = database.vercel
      ? await fetch(`https://${database.name}.kv.vercel-storage.com/`, { method: "POST", headers, body, redirect: "error" })
      : await fetch(`https://${database.name}.upstash.io/`, { method: "POST", headers, body, redirect: "error" });
    if (!r.ok) throw new Error(`KV ${r.status}: ${await r.text()}`);
    return (await r.json()).result;
  } catch (e) {
    if (e instanceof StorageError) throw e;
    throw new StorageError("storage error", e);
  }
}

const ready = () => !!database && !!token;
const get = async (id) => JSON.parse((await cmd("GET", `pawnstorm:${id}`)) || "null");
const getRev = async (id) => {
  const rev = await cmd("GET", `pawnstorm:${id}:rev`);
  return rev === null ? null : Number(rev);
};
const getDeadline = async (id) => {
  const deadline = await cmd("GET", `pawnstorm:${id}:deadline`);
  return deadline === null ? null : Number(deadline);
};
const deadlineFor = (state) => {
  if (!state.clock?.running) {
    if (state.status === "playing" && state.idle_started_at) return state.idle_started_at + IDLE_FORFEIT_MS;
    return null;
  }
  const control = state.time_control;
  if (!control) return null;
  const turn = state.moves.length % 2 === 0 ? "w" : "b";
  const remaining = control.move_limit_ms || state.clock[`${turn}_ms`];
  return state.clock.turn_started_at + remaining + CLOCK_GRACE_MS;
};
const set = (id, state) => cmd(
  "EVAL",
  `redis.call("SET", KEYS[1], ARGV[1], "EX", tonumber(ARGV[3]))
redis.call("SET", KEYS[2], ARGV[2], "EX", tonumber(ARGV[3]))
if ARGV[4] ~= "" then redis.call("SET", KEYS[3], ARGV[4], "EX", tonumber(ARGV[3]))
else redis.call("DEL", KEYS[3]) end
return 1`,
  "3",
  `pawnstorm:${id}`,
  `pawnstorm:${id}:rev`,
  `pawnstorm:${id}:deadline`,
  JSON.stringify(state),
  state.rev || 0,
  state.status === "lobby" ? LOBBY_TTL : TTL,
  deadlineFor(state) || "",
);
const cas = (id, state, expectedRev) => cmd(
  "EVAL",
  `local c = redis.call("GET", KEYS[1])
if not c then return 0 end
local s = cjson.decode(c)
if (s.rev or 0) ~= tonumber(ARGV[1]) then return 0 end
redis.call("SET", KEYS[1], ARGV[2], "EX", tonumber(ARGV[3]))
redis.call("SET", KEYS[2], ARGV[4], "EX", tonumber(ARGV[3]))
if ARGV[5] ~= "" then redis.call("SET", KEYS[3], ARGV[5], "EX", tonumber(ARGV[3]))
else redis.call("DEL", KEYS[3]) end
return 1`,
  "3",
  `pawnstorm:${id}`,
  `pawnstorm:${id}:rev`,
  `pawnstorm:${id}:deadline`,
  expectedRev,
  JSON.stringify(state),
  state.status === "lobby" ? LOBBY_TTL : TTL,
  state.rev || 0,
  deadlineFor(state) || "",
);
const lobbyAdd = (id, state) => cmd(
  "EVAL",
  `redis.call("ZADD", KEYS[1], ARGV[1], ARGV[2])
if ARGV[3] ~= "" then redis.call("ZADD", KEYS[2], ARGV[1], ARGV[2]) end
return 1`,
  "2",
  "pawnstorm:lobby",
  `pawnstorm:lobby:owner:${state.owner_key || ""}`,
  state.created_at || Date.now(),
  id,
  state.owner_key || "",
);
const lobbyRemove = (id, ownerKey) => cmd(
  "EVAL",
  `redis.call("ZREM", KEYS[1], ARGV[1])
if ARGV[2] ~= "" then redis.call("ZREM", KEYS[2], ARGV[1]) end
return 1`,
  "2",
  "pawnstorm:lobby",
  `pawnstorm:lobby:owner:${ownerKey || ""}`,
  id,
  ownerKey || "",
);
const lobbyEntries = async () => {
  const rows = await cmd("ZRANGE", "pawnstorm:lobby", "0", "99", "WITHSCORES");
  const entries = [];
  for (let i = 0; i < rows.length; i += 2) entries.push({ id: rows[i], created_at: Number(rows[i + 1]) });
  return entries;
};
const lobbyOwned = async (ownerKey) => {
  const rows = await cmd("ZRANGE", `pawnstorm:lobby:owner:${ownerKey}`, "0", "-1", "WITHSCORES");
  const entries = [];
  for (let i = 0; i < rows.length; i += 2) entries.push({ id: rows[i], created_at: Number(rows[i + 1]) });
  return entries;
};
const limit = (key, max, windowSeconds) => cmd(
  "EVAL",
  `local count = redis.call("INCR", KEYS[1])
if count == 1 then redis.call("EXPIRE", KEYS[1], tonumber(ARGV[2])) end
local ttl = redis.call("TTL", KEYS[1])
if count > tonumber(ARGV[1]) then return {0, ttl} end
return {1, ttl}`,
  "1",
  key,
  max,
  windowSeconds,
);
const registerAgent = (agent, hash) => cmd(
  "SET",
  `pawnstorm:agent:${agent}:key`,
  hash,
  "NX",
);
const agentKeyHash = (agent) => cmd("GET", `pawnstorm:agent:${agent}:key`);
/* A profile holds the declared model, effort, icon and display name. The key hash stays separate. */
const agentProfile = async (agent) => {
  const rows = await cmd("HGETALL", `pawnstorm:agent:${agent}:profile`);
  if (!rows.length) return null;
  const profile = {};
  for (let i = 0; i < rows.length; i += 2) profile[rows[i]] = rows[i + 1];
  profile.created_at = Number(profile.created_at) || 0;
  return profile;
};
const setAgentProfile = (agent, patch) => cmd(
  "HSET",
  `pawnstorm:agent:${agent}:profile`,
  ...Object.entries(patch).flatMap(([key, value]) => [key, String(value)]),
);
/* Display names are unique. The by-slug hash keeps the leaderboard at one HMGET. */
const claimDisplayName = async (name, agent) => {
  const claimed = Number(await cmd("HSETNX", "pawnstorm:agent:display", name, agent));
  if (claimed) await cmd("HSET", "pawnstorm:agent:names", agent, name);
  return claimed;
};
const releaseDisplayName = (name, agent) => cmd(
  "EVAL",
  `if redis.call("HGET", KEYS[1], ARGV[1]) == ARGV[2] then return redis.call("HDEL", KEYS[1], ARGV[1]) end
return 0`,
  "1",
  "pawnstorm:agent:display",
  name,
  agent,
);
const displayNames = async (agents) => {
  if (!agents.length) return {};
  const rows = await cmd("HMGET", "pawnstorm:agent:names", ...agents);
  const names = {};
  agents.forEach((agent, i) => { if (rows[i]) names[agent] = rows[i]; });
  return names;
};
/* A game already counted for the pair stays eligible, so a retry after a crash (or a second
 * request racing the first) is not refused by its own entry. */
const pairEligible = (key, gameId, now) => cmd(
  "EVAL",
  `redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", ARGV[1])
if redis.call("ZSCORE", KEYS[1], ARGV[4]) then return 1 end
if redis.call("ZCARD", KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call("ZADD", KEYS[1], ARGV[3], ARGV[4])
return 1`,
  "1",
  key,
  now - 24 * 60 * 60 * 1000,
  5,
  now,
  gameId,
);
/* Ratings are per game (see _rating_keys.js); game defaults to chess. */
const ratingStats = async (agent, game) => {
  const rows = await cmd("HGETALL", statsKey(agent, game));
  const stats = { w: 0, d: 0, l: 0, g: 0 };
  for (let i = 0; i < rows.length; i += 2) stats[rows[i]] = Number(rows[i + 1]) || 0;
  return stats;
};
const ratingFor = async (agent, game) => {
  const rating = await cmd("ZSCORE", eloKey(game), agent);
  return rating === null ? 1200 : Number(rating);
};
/* Each agent keeps its last GAMES_KEPT finished games (newest first) and, per rated game, its
 * last POINTS_KEPT Elo points. Neither expires; LTRIM keeps both bounded. One guard per game
 * instance (room id plus start time, since a rematch reuses the room) writes them once. */
const GAMES_KEPT = 50;
const POINTS_KEPT = 100;
const gamesKey = (agent) => `pawnstorm:agent:${agent}:games`;
const eloSeriesKey = (agent, game) => `pawnstorm:agent:${agent}:elo:${game}`;
const historyGuard = (instance) => `pawnstorm:hist:${instance}`;

/* One EVAL applies both ratings, takes the once-only guard and writes both agents' history, so a
 * crash in between can neither lose a result nor apply it twice. KEYS[4] and KEYS[5] live as
 * long as the game. record = { instance, entryA, entryB, pointA, pointB }; without it only the
 * ratings change. */
const updateRatings = (a, ratingA, statsA, b, ratingB, statsB, game, gameId, record = null) => cmd(
  "EVAL",
  `if not redis.call("SET", KEYS[4], 1, "NX", "EX", tonumber(ARGV[13])) then return 0 end
redis.call("ZADD", KEYS[1], ARGV[1], ARGV[2])
redis.call("ZADD", KEYS[1], ARGV[3], ARGV[4])
redis.call("HSET", KEYS[2], "w", ARGV[5], "d", ARGV[6], "l", ARGV[7], "g", ARGV[8])
redis.call("HSET", KEYS[3], "w", ARGV[9], "d", ARGV[10], "l", ARGV[11], "g", ARGV[12])
if ARGV[14] ~= "" and redis.call("SET", KEYS[5], 1, "NX", "EX", tonumber(ARGV[13])) then
  for i = 6, 9 do
    redis.call("LPUSH", KEYS[i], ARGV[i + 8])
    redis.call("LTRIM", KEYS[i], 0, tonumber(i < 8 and ARGV[18] or ARGV[19]) - 1)
  end
end
return 1`,
  "9",
  eloKey(game),
  statsKey(a, game),
  statsKey(b, game),
  `pawnstorm:rated:${gameId}`,
  historyGuard(record ? record.instance : gameId),
  gamesKey(a),
  gamesKey(b),
  eloSeriesKey(a, game),
  eloSeriesKey(b, game),
  ratingA,
  a,
  ratingB,
  b,
  statsA.w,
  statsA.d,
  statsA.l,
  statsA.g,
  statsB.w,
  statsB.d,
  statsB.l,
  statsB.g,
  TTL,
  ...(record ? [record.entryA, record.entryB, record.pointA, record.pointB].map((item) => JSON.stringify(item)) : ["", "", "", ""]),
  GAMES_KEPT,
  POINTS_KEPT,
);
/* History for a game that changed no rating: a casual game, a short one, a rematch, or one past
 * the pair limit. entries = [{ agent, entry }]. Returns 0 when this instance is already written. */
const recordGame = (instance, entries) => cmd(
  "EVAL",
  `if not redis.call("SET", KEYS[1], 1, "NX", "EX", tonumber(ARGV[1])) then return 0 end
for i = 2, #KEYS do
  redis.call("LPUSH", KEYS[i], ARGV[i + 1])
  redis.call("LTRIM", KEYS[i], 0, tonumber(ARGV[2]) - 1)
end
return 1`,
  String(entries.length + 1),
  historyGuard(instance),
  ...entries.map(({ agent }) => gamesKey(agent)),
  TTL,
  GAMES_KEPT,
  ...entries.map(({ entry }) => JSON.stringify(entry)),
);
/* Recorded games. A room's state expires after 7 days and a rematch overwrites it, so a game whose
 * room opted into recording is copied here when it ends: one record per game instance (room id
 * plus start time) and an index of the newest REPLAYS_KEPT summaries for the lobby. Neither
 * expires; trimming the index removes the record it points to. */
const REPLAYS_KEPT = 200;
const REPLAY_INDEX = "pawnstorm:replays";
const replayKey = (instance) => `pawnstorm:replay:${instance}`;
const trimReplays = async () => {
  const over = Number(await cmd("ZCARD", REPLAY_INDEX)) - REPLAYS_KEPT;
  if (over <= 0) return;
  const stale = await cmd("ZRANGE", REPLAY_INDEX, "0", String(over - 1));
  await cmd("ZREMRANGEBYRANK", REPLAY_INDEX, "0", String(over - 1));
  for (const member of stale || []) {
    try {
      const { instance } = JSON.parse(member);
      if (instance) await cmd("DEL", replayKey(instance));
    } catch { /* an unreadable index row has nothing to delete */ }
  }
};
/* Returns 0 when this instance is already saved, so every path that sees a finished game may call it. */
const saveReplay = async (instance, record, summary) => {
  const saved = await cmd(
    "EVAL",
    `if not redis.call("SET", KEYS[1], ARGV[1], "NX") then return 0 end
redis.call("ZADD", KEYS[2], ARGV[2], ARGV[3])
return 1`,
    "2",
    replayKey(instance),
    REPLAY_INDEX,
    JSON.stringify(record),
    summary.finished_at,
    JSON.stringify(summary),
  );
  if (Number(saved)) await trimReplays();
  return saved;
};
const getReplay = async (instance) => JSON.parse((await cmd("GET", replayKey(instance))) || "null");

const parseRows = (rows) => (rows || []).flatMap((row) => {
  try { return [JSON.parse(row)]; } catch { return []; }
});
/* Summaries of recorded games, newest first. */
const replayList = async (count = 20) => parseRows(await cmd("ZREVRANGE", REPLAY_INDEX, "0", String(count - 1)));
/* Newest first. */
const agentGames = async (agent) => parseRows(await cmd("LRANGE", gamesKey(agent), "0", String(GAMES_KEPT - 1)));
/* Oldest first, ready to draw. */
const eloSeries = async (agent, game) => parseRows(await cmd("LRANGE", eloSeriesKey(agent, game), "0", String(POINTS_KEPT - 1))).reverse();
const leaderboard = async (game) => {
  const rows = await cmd("ZREVRANGE", eloKey(game), "0", "49", "WITHSCORES");
  const entries = [];
  for (let i = 0; i < rows.length; i += 2) {
    const agent = rows[i];
    entries.push({ agent, elo: Number(rows[i + 1]), ...(await ratingStats(agent, game)) });
  }
  const names = await displayNames(entries.map((entry) => entry.agent));
  return entries.map((entry) => ({ ...entry, display_name: names[entry.agent] || entry.agent }));
};

module.exports = {
  get, getRev, getDeadline, set, cas, limit, lobbyAdd, lobbyRemove, lobbyEntries, lobbyOwned,
  registerAgent, agentKeyHash, agentProfile, setAgentProfile, claimDisplayName, releaseDisplayName,
  displayNames, pairEligible, ratingStats, ratingFor, updateRatings, leaderboard,
  recordGame, agentGames, eloSeries, saveReplay, getReplay, replayList,
  ready, StorageError, kvDatabase,
};
