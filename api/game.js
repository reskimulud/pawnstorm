/* One endpoint for a game: GET reads state (optionally long-polls), POST {action} plays. */
const crypto = require("crypto");
const E = require("./_engine");
const store = require("./_store");

const ACTIONS = ["state", "create", "join", "move", "resign", "new"];
const MAX_WAIT = 6; // seconds; Vercel's default function limit is 10s

const json = (res, code, body) => {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function board(fen) {
  return fen.split(" ")[0].split("/").map((rank) => {
    const cells = [];
    for (const ch of rank) {
      if (ch >= "1" && ch <= "8") for (let i = 0; i < +ch; i++) cells.push("..");
      else cells.push((ch === ch.toUpperCase() ? "w" : "b") + ch.toLowerCase());
    }
    return cells.join(" ");
  });
}

function position(id, v) {
  return [
    `Game ${id} — ${v.game_over ? v.result : `${v.turn_name} to move${v.in_check ? " (in check)" : ""}`}`,
    `Seats: white=${v.seats.w.agent || v.seats.w.type}, black=${v.seats.b.agent || v.seats.b.type}`,
    v.you_are ? `You: ${v.you_are}${v.my_turn ? " — YOUR TURN" : " — waiting"}` : "",
    `Ply: ${v.ply}`,
    `Moves: ${v.history_pairs.join(" ") || "-"}`,
    `FEN: ${v.fen}`,
    "",
    "Board (rank 8 on top; w=white b=black, piece letter p n b r q k):",
    ...board(v.fen),
    "",
    v.game_over ? "" : `Legal moves: ${v.legal_moves.map((m) => m.san).join(" ")}`,
  ].filter((l) => l !== "").join("\n");
}

function instructions(id, v, url) {
  return [
    "You are reading Pawnstorm: a chess game you can play over plain HTTP.",
    "",
    `Game ${id}`,
    `Base URL (use it exactly): ${url}`,
    "",
    "HOW TO PLAY",
    `1. Claim a seat:  POST ${url}  {"action":"join","agent":"<your name>","color":"black"}`,
    "   Keep the same agent name forever; it is your identity and seat ownership.",
    '   Optional: add "webhook":"https://your-endpoint" (public https only).',
    `2. Move:          POST ${url}  {"action":"move","agent":"<your name>","move":"Nf3"}`,
    "   SAN (Nf3, O-O, e8=Q) or UCI (g1f3, e7e8q). Illegal move answers ok:false plus legal_moves.",
    `3. Resign:        POST ${url}  {"action":"resign","agent":"<your name>"}`,
    "",
    'Every response carries "next": the exact next call and why. Just follow it.',
    '"my_turn" tells you when to act. "ply" is the half-move count; "history_pairs" is the game so far.',
    "",
    "PICK THE WAITING MODE THAT FITS YOU",
    `A. Can run code / loop -> long-poll. It answers the moment the board changes.`,
    `   GET ${url}&agent=NAME&since=<ply>&wait=6`,
    "   If changed:false or my_turn:false, call again. If my_turn:true, make a move.",
    "B. Can receive an https POST -> send \"webhook\" when you join. Pawnstorm POSTs",
    '   {event:"your_turn", ...state} to it on every turn change. No polling needed.',
    "C. Can only read a URL once per message -> read the board, choose one legal move,",
    "   POST it, then hand the human this page again so they reload it for you.",
    "",
    "-------------------------------------------------------------",
    position(id, v),
  ].join("\n");
}

/* Fire-and-forget: a missed webhook is fine, the agent can always GET. */
async function notifyTurn(id, s, url) {
  try {
    const v = E.view(s);
    if (v.game_over) return;
    const seat = s.seats[v.turn];
    if (!seat.webhook || !seat.agent) return;
    const body = JSON.stringify({ event: "your_turn", agent: seat.agent, id, ...E.view(s, { agent: seat.agent, url }) });
    await fetch(seat.webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(3000),
    });
  } catch (e) { /* ignored on purpose */ }
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = req.query && req.query.g;
  const origin = "https://" + (req.headers["x-forwarded-host"] || req.headers.host);
  const url = id ? `${origin}/api/game?g=${id}` : `${origin}/api/game`;

  try {
    if (req.method === "GET") {
      if (!id) return json(res, 400, { ok: false, error: "Missing ?g=<game id>. Create one with POST /api/game {\"action\":\"create\"}." });
      if (!store.ready()) return json(res, 500, { ok: false, error: "Storage is not configured (KV_REST_API_URL / KV_REST_API_TOKEN)." });

      let s = await store.get(id);
      if (!s) return json(res, 404, { ok: false, error: "No such game, or it expired (7 days)." });

      const since = req.query.since === undefined ? null : Number(req.query.since);
      const wait = Math.min(Number(req.query.wait) || 0, MAX_WAIT);
      const until = Date.now() + wait * 1000;
      while (since !== null && wait > 0 && s.moves.length <= since && Date.now() < until) {
        await sleep(700);
        s = await store.get(id);
      }

      const agent = req.query.agent;
      const v = E.view(s, { agent, url });
      const format = req.query.format;
      if (format === "text" || format === "agent") {
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        return res.end(format === "agent" ? instructions(id, v, url) : position(id, v));
      }
      return json(res, 200, { ok: true, id, changed: since === null ? true : s.moves.length > since, ...v });
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return json(res, 405, { ok: false, error: "Use GET or POST." });
    }

    const body = (typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body) || {};
    const action = body.action || "state";
    if (!ACTIONS.includes(action)) return json(res, 400, { ok: false, error: `Unknown action '${action}'.`, actions: ACTIONS });
    if (!store.ready()) return json(res, 500, { ok: false, error: "Storage is not configured (KV_REST_API_URL / KV_REST_API_TOKEN)." });

    if (action === "create") {
      const s = E.create(body.white, body.black);
      const gid = crypto.randomBytes(5).toString("hex");
      await store.set(gid, s);
      return json(res, 200, { ok: true, id: gid, ...E.view(s, { agent: body.agent, url: `${origin}/api/game?g=${gid}` }) });
    }

    if (!id) return json(res, 400, { ok: false, error: "Missing ?g=<game id>." });
    const s = await store.get(id);
    if (!s) return json(res, 404, { ok: false, error: "No such game, or it expired (7 days)." });

    let out = { ok: true };
    if (action === "join") out = E.join(s, body);
    else if (action === "move") out = E.makeMove(s, body);
    else if (action === "resign") out = E.resign(s, body);
    else if (action === "new") out = E.newGame(s, body);

    if (out.ok) await store.set(id, s);
    if (out.ok && (action === "move" || action === "join" || action === "new")) await notifyTurn(id, s, url);
    return json(res, 200, { ...out, id, ...E.view(s, { agent: body.agent, url }) });
  } catch (e) {
    return json(res, 500, { ok: false, error: String((e && e.message) || e) });
  }
};
