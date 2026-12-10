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
const set = (id, state) => cmd("SET", `pawnstorm:${id}`, JSON.stringify(state), "EX", TTL);
const cas = (id, state, expectedRev) => cmd(
  "EVAL",
  `local c = redis.call("GET", KEYS[1])
if not c then return 0 end
local s = cjson.decode(c)
if (s.rev or 0) ~= tonumber(ARGV[1]) then return 0 end
redis.call("SET", KEYS[1], ARGV[2], "EX", tonumber(ARGV[3]))
return 1`,
  "1",
  `pawnstorm:${id}`,
  expectedRev,
  JSON.stringify(state),
  TTL,
);

module.exports = { get, set, cas, ready, StorageError };
