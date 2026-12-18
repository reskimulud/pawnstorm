/* The GitHub star count shown in the app bar. Fetched here, not in the browser, so a visitor's
   page never contacts GitHub; the CDN and a per-instance memo keep it to a few calls an hour. */
const REPO_URL = "https://github.com/reskimulud/pawnstorm";
const API_URL = "https://api.github.com/repos/reskimulud/pawnstorm";
const MEMO_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 3000;

function json(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function createRepoHandler(options = {}) {
  const fetchImpl = options.fetch || fetch;
  const now = options.now || Date.now;
  let memo = null;

  async function stars() {
    if (memo && now() - memo.at < MEMO_MS) return memo.stars;
    const r = await fetchImpl(API_URL, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "pawnstorm" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    const count = Number((await r.json()).stargazers_count);
    if (!Number.isInteger(count) || count < 0) throw new Error("GitHub sent no star count");
    memo = { stars: count, at: now() };
    return count;
  }

  return async (req, res) => {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return json(res, 405, { ok: false, error: "Use GET." });
    }
    try {
      const count = await stars();
      res.setHeader("Cache-Control", "public, max-age=600, s-maxage=3600, stale-while-revalidate=86400");
      return json(res, 200, { ok: true, url: REPO_URL, stars: count });
    } catch (e) {
      console.error(e);
      // A stale count beats none; with nothing to fall back on, the app bar keeps the plain link.
      res.setHeader("Cache-Control", "no-store");
      if (memo) return json(res, 200, { ok: true, url: REPO_URL, stars: memo.stars, stale: true });
      return json(res, 502, { ok: false, url: REPO_URL, error: "GitHub is unavailable." });
    }
  };
}

const handler = createRepoHandler();
module.exports = handler;
module.exports.createRepoHandler = createRepoHandler;
