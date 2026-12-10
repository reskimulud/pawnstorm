const crypto = require("crypto");

class RateLimitError extends Error {
  constructor(retryAfter) {
    super("rate limited");
    this.name = "RateLimitError";
    this.statusCode = 429;
    this.retryAfter = retryAfter;
  }
}

function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const value = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return String(value || "unknown").split(",")[0].trim() || "unknown";
}

function rateKey(scope, ip, gameId) {
  const digest = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 20);
  return `pawnstorm:rl:${scope}:${gameId ? `${gameId}:` : ""}${digest}`;
}

async function checkRateLimit(store, { ip, scope, gameId, limit, windowSeconds }) {
  const [allowed, ttl] = await store.limit(rateKey(scope, ip, gameId), limit, windowSeconds);
  if (!allowed) throw new RateLimitError(Math.max(1, Number(ttl) || windowSeconds));
}

module.exports = { RateLimitError, clientIp, checkRateLimit };
