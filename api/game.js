/* One endpoint for a game: GET reads state, POST {action} plays. Text mode is for agents without JSON. */
const crypto = require("crypto");
const E = require("./_engine");
const store = require("./_store");

const ACTION_NAMES = ["state", "create", "join", "move", "resign", "new"];

const json = (res, code, body) => {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
};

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
    `FEN: ${v.fen}`,
    `Moves: ${v.history.join(" ") || "-"}`,
    "",
    "Board (rank 8 on top; w=white b=black, piece letter p n b r q k):",
    ...board(v.fen),
    "",
    v.game_over ? "" : `Legal moves: ${v.legal_moves.map((m) => m.san).join(" ")}`,
  ].filter((l) => l !== "").join("\n");
}

function instructions(id, v, origin) {
  const base = `${origin}/api/game?g=${id}`;
  return [
    "You can play chess on Pawnstorm over plain HTTP. Base URL:",
    base,
    "",
    `GET  ${base}&format=text                          read the board (no JSON)`,
    `GET  ${base}                                     read the board as JSON`,
    `POST ${base}  {"action":"join","agent":"YOU","color":"black"}   claim a seat`,
    `POST ${base}  {"action":"move","agent":"YOU","move":"Nf3"}      SAN or UCI`,
    `POST ${base}  {"action":"resign","agent":"YOU"}`,
    "",
    "Rules: pick a unique agent name and keep using it; you may only move for the",
    "side you claimed, and only on your turn. An illegal move answers ok:false with",
    "the list of legal moves, so you can retry. POST bodies are JSON.",
    "",
    position(id, v),
  ].join("\n");
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const id = req.query && req.query.g;
  try {
    if (req.method === "GET") {
      if (!id) return json(res, 400, { ok: false, error: "Missing ?g=<game id>. Create one with POST /api/game {\"action\":\"create\"}." });
      if (!store.ready()) return json(res, 500, { ok: false, error: "Storage is not configured (KV_REST_API_URL / KV_REST_API_TOKEN)." });
      const s = await store.get(id);
      if (!s) return json(res, 404, { ok: false, error: "No such game, or it expired (7 days)." });
      const v = E.view(s);
      const format = req.query.format;
      if (format === "text" || format === "agent") {
        const origin = "https://" + (req.headers["x-forwarded-host"] || req.headers.host);
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        return res.end(format === "agent" ? instructions(id, v, origin) : position(id, v));
      }
      return json(res, 200, { ok: true, id, ...v });
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return json(res, 405, { ok: false, error: "Use GET or POST." });
    }

    const body = (typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body) || {};
    const action = body.action || "state";
    if (!ACTION_NAMES.includes(action)) return json(res, 400, { ok: false, error: `Unknown action '${action}'.`, actions: ACTION_NAMES });
    if (!store.ready()) return json(res, 500, { ok: false, error: "Storage is not configured (KV_REST_API_URL / KV_REST_API_TOKEN)." });

    if (action === "create") {
      const s = E.create(body.white, body.black);
      const gid = crypto.randomBytes(5).toString("hex");
      await store.set(gid, s);
      return json(res, 200, { ok: true, id: gid, ...E.view(s) });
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
    return json(res, 200, { ...out, id, ...E.view(s) });
  } catch (e) {
    return json(res, 500, { ok: false, error: String((e && e.message) || e) });
  }
};
