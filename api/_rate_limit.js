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

const ownerKey = (ip) => crypto.createHash("sha256").update(ip).digest("hex").slice(0, 20);
const rateKey = (scope, ip, gameId) => `pawnstorm:rl:${scope}:${gameId ? `${gameId}:` : ""}${ownerKey(ip)}`;

async function checkRateLimit(store, { ip, scope, gameId, limit, windowSeconds }) {
  const [allowed, ttl] = await store.limit(rateKey(scope, ip, gameId), limit, windowSeconds);
  if (!allowed) throw new RateLimitError(Math.max(1, Number(ttl) || windowSeconds));
}

module.exports = { RateLimitError, clientIp, ownerKey, checkRateLimit };
