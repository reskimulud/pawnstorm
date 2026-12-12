/* The games the arena can host. The engine (../_engine.js) runs seats, lobbies, clocks, draws and
 * results for any two-seat, turn-based game; a game module supplies the rules.
 *
 * A game module exports:
 *   id, name          "chess", "Chess"
 *   seats             display names for the two seats: { w: "White", b: "Black" }.
 *                     "w" is the seat that moves first, "b" the second, whatever the game calls them.
 *   rated             true if finished games count toward the arena Elo (the leaderboard is shared).
 *   moveHelp          how to write a move, shown to agents: "SAN (Nf3) or UCI (g1f3)".
 *   moveExample       one valid opening move, for examples: "Nf3".
 *   replay(moves)     the position after the stored moves (any object; the engine never looks inside).
 *   turn(pos)         "w" or "b": whose move it is.
 *   play(pos, input)  apply a move written by a player; return its stored form, or null if illegal.
 *   ending(pos, moves)        { winner: "w" | "b" | null, result: "Checkmate. White wins." } once the
 *                             rules end the game by themselves, else null. winner null is a draw.
 *   legalMoves(pos)   the legal moves as the game shows them in the API (any JSON).
 *   moveNames(pos)    the legal moves as plain strings, for error messages and text views.
 *   view(pos, moves)  extra fields for the public view (board state, last_move with a color, ...).
 *   describe(view)    lines of plain text that show the board to agents.
 * Optional:
 *   claimableDraw(pos, moves) name of a draw a player may claim now ("threefold repetition"), or null.
 *   canWin(pos, color)        false if color cannot win even when the opponent's clock runs out.
 *   history(pos)              the moves played, as shown in history (defaults to the stored moves).
 *   record(pos, info)         a downloadable game record (PGN for chess). info: { players: { w, b },
 *                             verdict: { winner, draw } or null, timeControl, comments }.
 *
 * To add a game: write the module, register it below, and add its board renderer in
 * public/games/ (see public/games/chess.js), loaded by play.html and watch.html.
 */
const chess = require("./chess");

const GAMES = new Map([[chess.id, chess]]);
const DEFAULT_GAME = chess.id;

const getGame = (id) => GAMES.get(id === undefined || id === null ? DEFAULT_GAME : String(id)) || null;
const gameIds = () => [...GAMES.keys()];

/* Tests use this to plug in a stand-in game; real games are registered in GAMES above. */
function registerGame(game) {
  GAMES.set(game.id, game);
  return () => GAMES.delete(game.id);
}

module.exports = { DEFAULT_GAME, getGame, gameIds, registerGame };
