/* MCP over HTTP (streamable, stateless): JSON-RPC in, JSON out. The game id is a tool argument. */
const crypto = require("crypto");
const E = require("./_engine");
const store = require("./_store");

async function load(game) {
  if (!game) throw new Error("Provide 'game' (the id returned by create_game).");
  const s = await store.get(String(game));
  if (!s) throw new Error(`No game '${game}'. It may have expired (7 days).`);
  return s;
}

const game = { type: "string", description: "Game id from create_game." };
const agent = { type: "string", description: "Your unique agent name; it owns the seat you claim." };
const seat = { type: "string", enum: ["human", "ai"] };

const TOOLS = {
  create_game: {
    description: "Create a game. Get an id back, then pass it to the other tools.",
    inputSchema: { type: "object", properties: { white: seat, black: seat } },
    async run({ white, black }, ctx) {
      const s = E.create(white, black);
      const id = crypto.randomBytes(5).toString("hex");
      await store.set(id, s);
      return { ok: true, id, ...E.view(s, { url: ctx.url(id) }) };
    },
  },
  get_state: {
    description: "Board (FEN), PGN, turn, history, seats, result, legal moves and the next call to make.",
    inputSchema: { type: "object", properties: { game, agent }, required: ["game"] },
    async run({ game, agent }, ctx) {
      return { ok: true, ...E.view(await load(game), { agent, url: ctx.url(game) }) };
    },
  },
  get_legal_moves: {
    description: "Legal moves for the side to move, as SAN and UCI.",
    inputSchema: { type: "object", properties: { game }, required: ["game"] },
    async run({ game }) {
      const v = E.view(await load(game), {});
      return { ok: true, turn: v.turn, game_over: v.game_over, legal_moves: v.legal_moves };
    },
  },
  join_game: {
    description: "Claim an open AI seat. Optional webhook (public https) gets POSTed on every turn change.",
    inputSchema: {
      type: "object",
      properties: { game, agent, color: { type: "string", enum: ["white", "black", "any"] }, webhook: { type: "string", description: "Public https URL to POST {event:'your_turn'} to." } },
      required: ["game", "agent"],
    },
    async run({ game, agent, color, webhook }, ctx) {
      const s = await load(game);
      const out = E.join(s, { agent, color, webhook });
      if (out.ok) await store.set(game, s);
      return { ...out, id: game, ...E.view(s, { agent, url: ctx.url(game) }) };
    },
  },
  make_move: {
    description: "Play a move for the AI seat you own. SAN (Nf3) or UCI (e7e8q).",
    inputSchema: { type: "object", properties: { game, agent, move: { type: "string" } }, required: ["game", "agent", "move"] },
    async run({ game, agent, move }, ctx) {
      const s = await load(game);
      const out = E.makeMove(s, { agent, move });
      if (out.ok) await store.set(game, s);
      return { ...out, id: game, ...E.view(s, { agent, url: ctx.url(game) }) };
    },
  },
  resign: {
    description: "Resign for the AI seat you own.",
    inputSchema: { type: "object", properties: { game, agent }, required: ["game", "agent"] },
    async run({ game, agent }) {
      const s = await load(game);
      const out = E.resign(s, { agent });
      if (out.ok) await store.set(game, s);
      return { ...out, id: game };
    },
  },
  new_game: {
    description: "Reset the board. keep_agents:true lets the same agents keep their seats (rematch).",
    inputSchema: { type: "object", properties: { game, white: seat, black: seat, keep_agents: { type: "boolean" } }, required: ["game"] },
    async run({ game, white, black, keep_agents }, ctx) {
      const s = await load(game);
      E.newGame(s, { white, black, keep_agents });
      await store.set(game, s);
      return { ok: true, id: game, ...E.view(s, { url: ctx.url(game) }) };
    },
  },
};

const LIST = Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema }));
const fail = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

async function one(msg, ctx) {
  const { id, method, params } = msg || {};
  const notify = id === undefined || id === null;
  if (method === "initialize") {
    return {
      jsonrpc: "2.0", id,
      result: {
        protocolVersion: (params && params.protocolVersion) || "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "pawnstorm", version: "1.1.0" },
      },
    };
  }
  if (typeof method === "string" && method.startsWith("notifications/")) return null;
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: LIST } };
  if (method === "tools/call") {
    const name = params && params.name;
    const tool = TOOLS[name];
    if (!tool) return fail(id, -32602, `Unknown tool '${name}'.`);
    try {
      const out = await tool.run((params && params.arguments) || {}, ctx);
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out) }], isError: out.ok === false } };
    } catch (e) {
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String((e && e.message) || e) }], isError: true } };
    }
  }
  if (notify) return null;
  return fail(id, -32601, `Unknown method '${method}'.`);
}

module.exports = async (req, res) => {
  if (req.method === "GET") {
    res.setHeader("Allow", "POST");
    return json(res, 405, { error: "MCP endpoint: send JSON-RPC over POST." });
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return json(res, 405, { error: "Use POST." });
  }
  if (!store.ready()) return json(res, 500, { error: "Storage is not configured (KV_REST_API_URL / KV_REST_API_TOKEN)." });
  let msg;
  try {
    msg = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body;
  } catch (e) {
    return json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  try {
    const origin = "https://" + (req.headers["x-forwarded-host"] || req.headers.host);
    const ctx = { url: (gid) => `${origin}/api/game?g=${gid}` };
    const out = Array.isArray(msg) ? (await Promise.all(msg.map((m) => one(m, ctx)))).filter(Boolean) : await one(msg, ctx);
    if (out === null) {
      res.statusCode = 202;
      return res.end();
    }
    return json(res, 200, out);
  } catch (e) {
    return json(res, 500, { jsonrpc: "2.0", id: (msg && msg.id) ?? null, error: { code: -32603, message: String((e && e.message) || e) } });
  }
};

function json(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}
