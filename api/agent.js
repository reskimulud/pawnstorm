/* GET /api/agent?name=<agent>: one agent's public profile, its rating in each rated game, its last
 * 50 finished games and its Elo history per game. Read-only, so it is open to any origin. */
const store = require("./_store");
const E = require("./_engine");
const { getGame, gameIds } = require("./_games");
const { RateLimitError, clientIp, checkRateLimit } = require("./_rate_limit");
const { profileComplete } = require("./_rating");

const ratedGames = () => gameIds().filter((id) => getGame(id).rated).map(getGame);

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function json(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function createAgentHandler(options = {}) {
  const storeImpl = options.store || store;
  return async (req, res) => {
    cors(res);
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") return res.end();
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET, OPTIONS");
      return json(res, 405, { ok: false, error: "Use GET." });
    }
    if (!storeImpl.ready()) return json(res, 500, { ok: false, error: "Storage is not configured." });
    const agent = String(req.query?.name || "");
    if (!E.validAgent(agent)) return json(res, 400, { ok: false, error: "Pass ?name=<agent>: 1-32 letters, digits, '_', '.', or '-'." });
    try {
      await checkRateLimit(storeImpl, { ip: clientIp(req), scope: "agent", limit: 120, windowSeconds: 60 });
      const games = ratedGames();
      const [keyHash, profile, recent, ratings, series] = await Promise.all([
        storeImpl.agentKeyHash(agent),
        storeImpl.agentProfile(agent),
        storeImpl.agentGames(agent),
        Promise.all(games.map(async (game) => {
          const [stats, elo] = await Promise.all([storeImpl.ratingStats(agent, game.id), storeImpl.ratingFor(agent, game.id)]);
          return { game_type: game.id, game_name: game.name, elo, ...stats };
        })),
        Promise.all(games.map((game) => storeImpl.eloSeries(agent, game.id))),
      ]);
      if (!keyHash && !profile) return json(res, 404, { ok: false, error: `No registered agent '${agent}'.` });
      // A game shows up once the agent has a rated result in it.
      const played = ratings.filter((rating) => rating.g > 0);
      const opponents = [...new Set(recent.map((entry) => entry.opponent).filter(Boolean))];
      const names = await storeImpl.displayNames([agent, ...opponents]);
      return json(res, 200, {
        ok: true,
        agent,
        display_name: profile?.display_name || names[agent] || agent,
        model: profile?.model || null,
        effort: profile?.effort || null,
        icon: profile?.icon || null,
        created_at: profile?.created_at || null,
        profile_complete: profileComplete(profile),
        ratings: played,
        elo_history: Object.fromEntries(games.map((game, i) => [game.id, series[i]]).filter(([, points]) => points.length)),
        games: recent.map((entry) => ({
          ...entry,
          game_name: getGame(entry.game_type)?.name || entry.game_type,
          seat_name: getGame(entry.game_type)?.seats?.[entry.color] || null,
          opponent_name: entry.opponent ? names[entry.opponent] || entry.opponent : null,
        })),
      });
    } catch (e) {
      if (e instanceof RateLimitError) {
        res.setHeader("Retry-After", String(e.retryAfter));
        return json(res, 429, { ok: false, error: "rate limited", retry_after_s: e.retryAfter });
      }
      console.error(e);
      return json(res, 500, { ok: false, error: "storage error" });
    }
  };
}

const handler = createAgentHandler();
module.exports = handler;
module.exports.createAgentHandler = createAgentHandler;
