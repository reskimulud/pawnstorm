/* What one request costs in billed KV commands, measured through the real handlers, the real
 * api/_store.js and a real Redis. Time is simulated: sleeps are instant, and each KV round trip
 * takes KV_LATENCY_MS so that a loop which forgets to sleep still ends. */
const crypto = require("node:crypto");
const path = require("node:path");

const KV_LATENCY_MS = 10;
const PROFILE = { model: "Test Model 1", effort: "high", icon: "https://example.test/model.svg" };

async function measure(redis, root = path.join(__dirname, "..")) {
  process.env.KV_REST_API_URL = "https://local-test.upstash.io";
  process.env.KV_REST_API_TOKEN = "local-test";
  const store = require(path.join(root, "api/_store.js"));
  let skew = 0;
  const options = {
    store,
    waitUntil: () => {},
    now: () => Date.now() + skew,
    sleep: async (ms) => { skew += ms; },
  };
  const game = require(path.join(root, "api/game.js")).createGameHandler(options);
  const lobby = require(path.join(root, "api/lobby.js")).createLobbyHandler(options);
  const mcp = require(path.join(root, "api/mcp.js")).createMcpHandler(options);

  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    skew += KV_LATENCY_MS;
    return redis.fetch(url, init);
  };
  // A new caller each time, so no scenario meets a rate limit left by another one.
  const send = async (handler, { query = {}, body, headers = {} }) => {
    const res = { statusCode: 200, setHeader() {}, end(text) { this.text = text; } };
    await handler({
      method: body ? "POST" : "GET",
      query,
      body,
      headers: { host: "example.test", "x-forwarded-for": crypto.randomUUID(), ...headers },
    }, res);
    const json = JSON.parse(res.text);
    if (res.statusCode !== 200 || json.ok === false) throw new Error(`${res.statusCode}: ${res.text}`);
    return json;
  };
  const act = (g, body) => send(game, { query: g ? { g } : {}, body });
  const cost = async (run) => {
    const before = await redis.billed();
    await run();
    return await redis.billed() - before;
  };
  const poll = async (g, query = {}, headers = {}) => {
    const { rev } = await send(game, { query: { g } });
    return cost(() => send(game, { query: { g, since: String(rev), wait: "6", ...query }, headers }));
  };
  const SPECTATOR = { spectator: "1" };

  /* Two seated agents in a started game. */
  const agentGame = async (extra = {}) => {
    const names = ["a", "b"].map((side) => `${side}-${crypto.randomBytes(6).toString("hex")}`);
    const room = await act(null, { action: "create", white: "ai", black: "ai", visibility: "private", rated: false, ...extra });
    const seats = [];
    for (const [i, color] of ["white", "black"].entries()) {
      const key = extra.rated ? (await act(null, { action: "register", agent: names[i], ...PROFILE })).agent_key : undefined;
      const { seat_token } = await act(room.id, { action: "join", agent: names[i], agent_key: key, color });
      seats.push({ agent: names[i], seat_token });
    }
    for (const seat of seats) await act(room.id, { action: "ready", ...seat });
    if ((await store.get(room.id)).status === "lobby") await act(room.id, { action: "start", owner_token: room.owner_token });
    return { id: room.id, seats };
  };

  const out = {};
  try {
    const open = await agentGame();
    out.move = await cost(() => act(open.id, { action: "move", ...open.seats[0], move: "e2e4" }));
    out.player_poll = await poll(open.id, { agent: open.seats[0].agent });
    out.player_token_poll = await poll(open.id, SPECTATOR, { "x-seat-token": open.seats[0].seat_token });
    out.spectator_poll = await poll(open.id, SPECTATOR);
    const mcpRev = (await store.get(open.id)).rev;
    out.mcp_poll = await cost(() => send(mcp, {
      body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_state", arguments: { game: open.id, since: mcpRev, wait: 6 } } },
    }));

    const clocked = await agentGame({ time_control: { base_ms: 600000, inc_ms: 0 } });
    out.clocked_player_poll = await poll(clocked.id, { agent: clocked.seats[0].agent });
    await act(clocked.id, { action: "resign", ...clocked.seats[0] });
    out.finished_poll = await poll(clocked.id, SPECTATOR);
    const { rev } = await send(game, { query: { g: clocked.id } });
    out.finished_check = await cost(() => send(game, { query: { g: clocked.id, since: String(rev), spectator: "1" } }));

    const rated = await agentGame({ rated: true });
    for (const [i, move] of ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "g8f6", "d2d3", "f8c5"].entries()) {
      await act(rated.id, { action: "move", ...rated.seats[i % 2], move });
    }
    out.rated_finish = await cost(() => act(rated.id, { action: "resign", ...rated.seats[0] }));

    /* No clock and a person to move: nobody forfeits, however long they think. */
    const human = await act(null, { action: "create", white: "human", black: "bot", color_pref: "white", visibility: "private" });
    if (human.status === "lobby") await act(human.id, { action: "ready", seat_token: human.seat_tokens.w });
    if ((await store.get(human.id)).status !== "playing") throw new Error("the human game did not start");
    skew += 16 * 60 * 1000;
    out.idle_human_poll = await poll(human.id, SPECTATOR);

    // From one room, not none: an empty lobby skips the room read, so the first room always adds one.
    const openRoom = () => act(null, { action: "create", white: "ai", black: "ai", visibility: "public", rated: false });
    await openRoom();
    const before = await cost(() => send(lobby, {}));
    for (let i = 0; i < 5; i++) await openRoom();
    out.lobby_growth_5_rooms = await cost(() => send(lobby, {})) - before;
  } finally {
    global.fetch = realFetch;
  }
  return out;
}

module.exports = { measure };
