/* Local dev server: serves public/ and the api/ handlers on an in-memory store. No Redis, no Vercel. */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { MemoryStore } = require("./tests/memory-store");
const { createGameHandler } = require("./api/game");
const { createLobbyHandler } = require("./api/lobby");
const { createLeaderboardHandler } = require("./api/leaderboard");
const { createAgentHandler } = require("./api/agent");
const { createRepoHandler } = require("./api/repo");

const PUBLIC = path.join(__dirname, "public");
const PORT = Number(process.env.PORT) || 3000;
const store = new MemoryStore();
const api = {
  "/api/game": createGameHandler({ store, waitUntil: () => {} }),
  "/api/lobby": createLobbyHandler({ store }),
  "/api/leaderboard": createLeaderboardHandler({ store }),
  "/api/agent": createAgentHandler({ store }),
  "/api/repo": createRepoHandler(),
};
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

function sendStatic(raw, pathname) {
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    raw.writeHead(404, { "content-type": "text/plain" });
    return raw.end("Not found");
  }
  raw.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(raw);
}

function sendApi(raw, handler, { method, query, headers, body }) {
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(payload = "") {
      raw.writeHead(this.statusCode, { ...this.headers, "content-length": Buffer.byteLength(payload) });
      raw.end(payload);
    },
  };
  Promise.resolve(handler({ method, query, headers, body }, res))
    .catch((e) => {
      console.error(e);
      if (!raw.headersSent) {
        res.statusCode = 500;
        res.headers = { "content-type": "application/json; charset=utf-8" };
        res.end(JSON.stringify({ ok: false, error: e.message }));
      }
    });
}

http.createServer((req, raw) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const handler = api[url.pathname];
  if (!handler) return sendStatic(raw, url.pathname);

  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const payload = Buffer.concat(chunks).toString("utf8");
    sendApi(raw, handler, {
      method: req.method,
      query: Object.fromEntries(url.searchParams),
      headers: { ...req.headers, "x-forwarded-for": "127.0.0.1" },
      body: payload,
    });
  });
}).listen(PORT, () => {
  console.log(`Pawnstorm dev server: http://localhost:${PORT}`);
});
