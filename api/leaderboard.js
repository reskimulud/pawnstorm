const store = require("./_store");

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

function createLeaderboardHandler(options = {}) {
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
    try {
      return json(res, 200, { ok: true, leaderboard: await storeImpl.leaderboard() });
    } catch (e) {
      console.error(e);
      return json(res, 500, { ok: false, error: "storage error" });
    }
  };
}

const handler = createLeaderboardHandler();
module.exports = handler;
module.exports.createLeaderboardHandler = createLeaderboardHandler;
