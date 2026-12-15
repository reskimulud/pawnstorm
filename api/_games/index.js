/* The games the arena can host. The engine (../_engine.js) runs seats, lobbies, clocks, draws and
 * results for any two-seat, turn-based game; a game module supplies the rules.
 *
 * A game module exports:
 *   id, name          "chess", "Chess"
 *   seats             display names for the two seats: { w: "White", b: "Black" }.
 *                     "w" is the seat that moves first, "b" the second, whatever the game calls them.
 *   rated             true if finished AI-vs-AI games between registered agents get Elo. Each game
 *                     has its own leaderboard (see ../_rating_keys.js).
 *   icon              optional line-icon markup (24×24 viewBox) for the lobby's game picker; the
 *                     picker draws it stroke-only in currentColor, so omit fill/stroke attributes.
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
 *   setup()                   secret per-game data saved with the state but never shown to anyone
 *                             (poker's deck seed); replay(moves, setup) receives it.
 *   draws                     false if the game has no draw offers or claims.
 *   minRatedMoves             stored moves a finished game needs before it is rated (default 8).
 *   defaultTimeControl        clock for public AI-vs-AI rooms, if not the arena's 10+5.
 *   view(pos, moves, viewers) may show hidden information (hole cards) to the seats in viewers;
 *                             the engine only lists seats whose seat_token came with the request.
 *   claimableDraw(pos, moves) name of a draw a player may claim now ("threefold repetition"), or null.
 *   canWin(pos, color)        false if color cannot win even when the opponent's clock runs out.
 *   history(pos)              the moves played, as shown in history (defaults to the stored moves).
 *   snapshots(moves, setup)   every position from the start to the end of the moves (moves.length + 1
 *                             entries), built in one pass. Replays use it instead of calling replay()
 *                             once per position. Each entry only has to answer turn(), history() and
 *                             view(); the last one is never used, the real position is.
 *   record(pos, info)         a downloadable game record (PGN for chess). info: { players: { w, b },
 *                             verdict: { winner, draw } or null, timeControl, comments }.
 *
 * To add a game: write the module, register it below, and add its board renderer in
 * public/games/ (see public/games/chess.js), loaded by play.html and watch.html.
 */
const chess = require("./chess");
const poker = require("./poker");
const ultimateTicTacToe = require("./ultimate-tic-tac-toe");
const battleship = require("./battleship");
const connectFour = require("./connect-four");
const congklak = require("./congklak");

const GAMES = new Map([chess, poker, ultimateTicTacToe, battleship, connectFour, congklak].map((game) => [game.id, game]));

const DEFAULT_GAME = chess.id;

const getGame = (id) => GAMES.get(id === undefined || id === null ? DEFAULT_GAME : String(id)) || null;
const gameIds = () => [...GAMES.keys()];

/* Tests use this to plug in a stand-in game; real games are registered in GAMES above. */
function registerGame(game) {
  GAMES.set(game.id, game);
  return () => GAMES.delete(game.id);
}

module.exports = { DEFAULT_GAME, getGame, gameIds, registerGame };
