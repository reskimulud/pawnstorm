/* Upstash Redis over its REST API. No SDK, no dependency. */
const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const TTL = 604800; // 7 days

class StorageError extends Error {
  constructor(message, cause) {
    super(message, { cause });
    this.name = "StorageError";
  }
}

async function cmd(...args) {
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(args),
    });
    if (!r.ok) throw new Error(`KV ${r.status}: ${await r.text()}`);
    return (await r.json()).result;
  } catch (e) {
    if (e instanceof StorageError) throw e;
    throw new StorageError("storage error", e);
  }
}

const ready = () => !!url && !!token;
const get = async (id) => JSON.parse((await cmd("GET", `pawnstorm:${id}`)) || "null");
const getRev = async (id) => {
  const rev = await cmd("GET", `pawnstorm:${id}:rev`);
  return rev === null ? null : Number(rev);
};
const set = (id, state) => cmd(
  "EVAL",
  `redis.call("SET", KEYS[1], ARGV[1], "EX", tonumber(ARGV[3]))
redis.call("SET", KEYS[2], ARGV[2], "EX", tonumber(ARGV[3]))
return 1`,
  "2",
  `pawnstorm:${id}`,
  `pawnstorm:${id}:rev`,
  JSON.stringify(state),
  state.rev || 0,
  TTL,
);
const cas = (id, state, expectedRev) => cmd(
  "EVAL",
  `local c = redis.call("GET", KEYS[1])
if not c then return 0 end
local s = cjson.decode(c)
if (s.rev or 0) ~= tonumber(ARGV[1]) then return 0 end
redis.call("SET", KEYS[1], ARGV[2], "EX", tonumber(ARGV[3]))
redis.call("SET", KEYS[2], ARGV[4], "EX", tonumber(ARGV[3]))
return 1`,
  "2",
  `pawnstorm:${id}`,
  `pawnstorm:${id}:rev`,
  expectedRev,
  JSON.stringify(state),
  TTL,
  state.rev || 0,
);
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

module.exports = { get, getRev, set, cas, limit, ready, StorageError };
