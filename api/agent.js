/* GET /api/agent?name=<slug> - returns agent profile, recent games, and Elo history per game */
const store = require("./_store");

function json(res, status, data) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(data));
}

function parseQuery(url) {
  const query = {};
  if (url.includes("?")) {
    const params = new URLSearchParams(url.split("?")[1]);
    for (const [key, value] of params) query[key] = value;
  }
  return query;
}

module.exports = async (req, res) => {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return json(res, 405, { ok: false, error: "Use GET." });
  }
  if (!store.ready()) return json(res, 500, { ok: false, error: "Storage is not configured." });

  const query = parseQuery(req.url);
  const name = query.name;
  if (!name || typeof name !== "string") return json(res, 400, { ok: false, error: "Missing 'name' query parameter." });
  if (!/^[A-Za-z0-9_.-]{1,32}$/.test(name)) return json(res, 400, { ok: false, error: "Invalid agent name." });

  const profile = await store.agentProfile(name);
  if (!profile) return json(res, 404, { ok: false, error: "Agent not found." });

  const history = await store.agentHistory(name, 50);
  const games = history.map((entry) => ({
    game_id: entry.game_id,
    game_type: entry.game_type,
    opponent: entry.opponent,
    my_color: entry.my_color,
    result: entry.result,
    elo: entry.elo,
    elo_change: entry.elo_change ?? null,
    rated: entry.rated,
    ts: entry.ts,
  }));

  const gameTypes = [...new Set(history.map((h) => h.game_type).filter(Boolean))];
  const elo_history = {};
  for (const gt of gameTypes) {
    elo_history[gt] = await store.agentEloHistory(name, gt);
  }

  return json(res, 200, {
    ok: true,
    agent: name,
    display_name: profile.display_name,
    model: profile.model,
    effort: profile.effort,
    icon: profile.icon,
    created_at: profile.created_at,
    games,
    elo_history,
  });
};