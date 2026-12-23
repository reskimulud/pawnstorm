const store = require("./_store");
const { validGameId } = require("./_game_id");
const { seatOpen, gameOf } = require("./_engine");
const { gameIds, getGame } = require("./_games");
const { getBot, LEVELS, DEFAULT_LEVEL } = require("./_bots");

const LOBBY_MAX_AGE = 30 * 60 * 1000;
const HISTORY_SHOWN = 10;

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

function createLobbyHandler(options = {}) {
  const storeImpl = options.store || store;
  const now = options.now || Date.now;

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
      const entries = await storeImpl.lobbyEntries();
      const games = [];
      const states = await storeImpl.getMany(entries.map((entry) => entry.id));
      for (const [i, entry] of entries.entries()) {
        if (!validGameId(entry.id)) {
          await storeImpl.lobbyRemove(entry.id, "");
          continue;
        }
        const state = states[i];
        const status = state ? state.status || "playing" : null;
        const openSeats = status === "lobby"
          ? ["w", "b"].filter((color) => seatOpen(state.seats[color]))
          : [];
        const stale = status === "lobby" && now() - (state?.created_at || entry.created_at) > LOBBY_MAX_AGE;
        if (!state || state.visibility !== "public" || status === "finished" || stale || (status === "lobby" && !openSeats.length)) {
          await storeImpl.lobbyRemove(entry.id, state?.owner_key || "");
          continue;
        }
        const game = gameOf(state);
        games.push({
          id: entry.id,
          game_type: game.id,
          game_name: game.name,
          seat_names: { ...game.seats },
          status,
          open_seats: openSeats,
          seat_types: { w: state.seats.w.type, b: state.seats.b.type },
          time_control: state.time_control || null,
          rated: !!state.rated,
          age_s: Math.max(0, Math.floor((now() - state.created_at) / 1000)),
        });
      }
      const game_types = gameIds().map((id) => {
        const game = getGame(id);
        return { id, name: game.name, seats: { ...game.seats }, rated: !!game.rated, icon: game.icon || null, bot: getBot(id) ? { levels: LEVELS, default_level: DEFAULT_LEVEL } : null };
      });
      // Recorded games of public rooms, newest first. A private room keeps its record for its own link only.
      const history = (await storeImpl.replayList(40))
        .filter((entry) => entry.visibility === "public")
        .slice(0, HISTORY_SHOWN)
        .map(({ instance, visibility, ...entry }) => ({ ...entry, age_s: Math.max(0, Math.floor((now() - entry.finished_at) / 1000)) }));
      return json(res, 200, { ok: true, game_types, games: games.slice(0, 50), history });
    } catch (e) {
      console.error(e);
      return json(res, 500, { ok: false, error: "storage error" });
    }
  };
}

const handler = createLobbyHandler();
module.exports = handler;
module.exports.createLobbyHandler = createLobbyHandler;
