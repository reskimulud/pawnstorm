/* The KV bill of the requests that run all day. Needs a throwaway Redis, because only a real one runs
 * the Lua scripts and counts what is inside them:
 *   REDIS_URL=redis://127.0.0.1:6379 node --test tests/kv-budget.test.js
 * It leaves a few test rooms and agents behind, so never point it at a database you care about. */
const assert = require("node:assert/strict");
const test = require("node:test");
const { connectRedis } = require("./redis-rest");
const { measure } = require("./kv-scenarios");

/* Billed commands per request. Each poll is a full 6-second wait in which nothing happens; its count
 * includes the one EXPIRE that a caller's first request in a minute adds. */
const BUDGET = {
  move: 8,
  player_poll: 10,
  player_token_poll: 10,
  clocked_player_poll: 10,
  mcp_poll: 10,
  spectator_poll: 7,
  idle_human_poll: 7,
  finished_poll: 5,
  finished_check: 4,
  rated_finish: 49,
  lobby_growth_5_rooms: 0,
};

const url = process.env.REDIS_URL;

test("requests stay within their KV command budget", { skip: url ? false : "set REDIS_URL to a throwaway Redis" }, async (t) => {
  const redis = await connectRedis(url);
  try {
    const spent = await measure(redis);
    assert.deepEqual(Object.keys(spent).sort(), Object.keys(BUDGET).sort());
    for (const [name, limit] of Object.entries(BUDGET)) {
      t.diagnostic(`${name}: ${spent[name]} of ${limit}`);
      assert.ok(spent[name] <= limit, `${name} costs ${spent[name]} commands, over its budget of ${limit}`);
    }
  } finally {
    redis.close();
  }
});
