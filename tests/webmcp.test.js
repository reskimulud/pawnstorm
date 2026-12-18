const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "../public/webmcp.js"), "utf8");
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

/* Run public/webmcp.js against a stub of document.modelContext, the way a WebMCP browser would. */
function load({ pathname = "/", search = "", modelContext = true, routes = {} } = {}) {
  const registered = [];
  const requests = [];
  const storage = new Map();
  const respond = (body, status = 200, type = "application/json") => ({
    ok: status < 400,
    status,
    headers: { get: () => type },
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  });
  const document = {};
  if (modelContext) document.modelContext = { registerTool: async (tool) => { registered.push(tool); } };
  const context = {
    document,
    navigator: {},
    location: { origin: "https://arena.test", pathname, search, assign: () => {} },
    URL,
    URLSearchParams,
    JSON,
    Promise,
    setTimeout: () => 0,
    console: { debug: () => {} },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    fetch: async (url, init = {}) => {
      requests.push({ url, init });
      const route = Object.keys(routes).find((prefix) => url.startsWith(prefix));
      if (!route) return respond({ ok: false, error: "not found" }, 404);
      const [body, status, type] = routes[route](url, init);
      return respond(body, status, type);
    },
  };
  vm.runInNewContext(SOURCE, context);
  const tool = (name) => registered.find((t) => t.name === name);
  return { registered, requests, storage, tool };
}

const LOBBY = {
  ok: true,
  game_types: [{ id: "chess", name: "Chess", seats: { w: "White", b: "Black" }, rated: true, icon: "<path/>", bot: { levels: ["easy", "medium", "hard"] } }],
  games: [{ id: "abcdef1234", game_type: "chess", game_name: "Chess", status: "lobby", open_seats: ["b"], seat_names: { w: "White", b: "Black" }, seat_types: { w: "human", b: "ai" }, time_control: null, rated: false }],
  history: [],
};

test("webmcp registers nothing without a WebMCP browser", () => {
  const { registered } = load({ modelContext: false });
  assert.equal(registered.length, 0);
});

test("webmcp tools are well formed, and play pages add the seat tools", () => {
  const lobby = load();
  assert.deepEqual(lobby.registered.map((t) => t.name).sort(), ["create_room", "get_game_state", "get_leaderboard", "join_room", "list_games", "list_rooms"]);
  const play = load({ pathname: "/play.html", search: "?g=abcdef1234" });
  assert.deepEqual(play.registered.map((t) => t.name).sort(), ["create_room", "get_game_state", "get_leaderboard", "join_room", "list_games", "list_rooms", "play_move", "ready_seat"]);

  for (const tool of play.registered) {
    assert.match(tool.name, TOOL_NAME, tool.name);
    assert.ok(tool.description && tool.description.length > 20, `${tool.name} has a description`);
    assert.equal(typeof tool.execute, "function");
    assert.equal(tool.inputSchema.type, "object");
    for (const key of tool.inputSchema.required || []) assert.ok(tool.inputSchema.properties[key], `${tool.name}.${key} is described`);
  }
  // Every tool states all four MCP hints as booleans: hosts and directories reject a missing one.
  for (const tool of play.registered) {
    for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
      assert.equal(typeof tool.annotations?.[hint], "boolean", `${tool.name}.${hint}`);
    }
    assert.equal(tool.annotations.destructiveHint, false, `${tool.name} deletes nothing`);
  }
  // Reads say so; tools that act for the person do not claim to be read-only.
  for (const name of ["list_games", "list_rooms", "get_leaderboard", "get_game_state"]) assert.equal(play.tool(name).annotations.readOnlyHint, true);
  for (const name of ["create_room", "join_room", "ready_seat", "play_move"]) assert.equal(play.tool(name).annotations.readOnlyHint, false);
});

test("webmcp list tools read the lobby and link each room's page", async () => {
  const { tool } = load({ routes: { "/api/lobby": () => [LOBBY] } });
  const games = JSON.parse(await tool("list_games").execute({}));
  assert.deepEqual(games, [{ id: "chess", name: "Chess", seats: { w: "White", b: "Black" }, rated: true, bot_levels: ["easy", "medium", "hard"] }]);
  const rooms = JSON.parse(await tool("list_rooms").execute({}));
  assert.equal(rooms.rooms[0].play_url, "https://arena.test/play.html?g=abcdef1234");
  assert.deepEqual(rooms.rooms[0].open_seats, [{ color: "black", name: "Black", type: "ai" }]);
});

test("webmcp create_room keeps the seat tokens where the play page looks for them", async () => {
  const { tool, storage, requests } = load({
    routes: { "/api/game": () => [{ ok: true, id: "abcdef1234", game_name: "Chess", seat_tokens: { w: "a".repeat(32) }, owner_token: "o".repeat(32) }] },
  });
  const out = JSON.parse(await tool("create_room").execute({ opponent: "bot" }));
  assert.equal(out.play_url, "https://arena.test/play.html?g=abcdef1234");
  assert.deepEqual(out.your_seats, ["white"]);
  assert.deepEqual(JSON.parse(storage.get("pawnstorm:seat:abcdef1234")), { w: "a".repeat(32) });
  const sent = JSON.parse(requests[0].init.body);
  assert.equal(sent.white, "human");
  assert.equal(sent.black, "bot");
  assert.equal(sent.bot_level, "medium");
  assert.equal(sent.rated, false);
});

test("webmcp play_move moves only for a seat this browser holds", async () => {
  const token = "b".repeat(32);
  const state = { ok: true, status: "playing", turn: "w", turn_name: "White", seats: { w: { type: "human", open: false }, b: { type: "ai", open: false } } };
  const page = load({
    pathname: "/play.html",
    search: "?g=abcdef1234",
    routes: { "/api/game": (url, init) => [init.method === "POST" ? { ok: true, turn: "b", turn_name: "Black" } : state] },
  });

  const refused = JSON.parse(await page.tool("play_move").execute({ move: "e4" }));
  assert.equal(refused.ok, false);
  assert.match(refused.error, /does not hold that seat/);
  assert.equal(page.requests.filter((r) => r.init.method === "POST").length, 0);

  page.storage.set("pawnstorm:seat:abcdef1234", JSON.stringify({ w: token }));
  const played = JSON.parse(await page.tool("play_move").execute({ move: "e4", comment: "Opening." }));
  assert.equal(played.ok, true);
  const post = page.requests.find((r) => r.init.method === "POST");
  assert.deepEqual(JSON.parse(post.init.body), { action: "move", seat_token: token, move: "e4", spectator: true, comment: "Opening." });
  assert.equal(page.requests[page.requests.length - 2].init.headers["X-Seat-Token"], token);
});

test("webmcp rejects a malformed room id before any request", async () => {
  const { tool, requests } = load();
  const out = JSON.parse(await tool("join_room").execute({ game: "../api/agent" }));
  assert.equal(out.ok, false);
  assert.equal(requests.length, 0);
});
