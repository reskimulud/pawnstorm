/* Upstash Redis over its REST API. No SDK, no dependency. */
const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const TTL = 604800; // 7 days

async function cmd(...args) {
  const r = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`KV ${r.status}: ${await r.text()}`);
  return (await r.json()).result;
}

const ready = () => !!url && !!token;
const get = async (id) => JSON.parse((await cmd("GET", `pawnstorm:${id}`)) || "null");
const set = (id, state) => cmd("SET", `pawnstorm:${id}`, JSON.stringify(state), "EX", TTL);

module.exports = { get, set, ready };
