/* Built-in opponents. A bot is a game's rules plus a way to pick a move, so one can sit in a seat and
 * answer instantly. Each game has its own bot because the right algorithm depends on the game:
 * alpha-beta search where everything is visible (chess, Connect Four), Monte Carlo tree search for
 * Ultimate Tic-Tac-Toe, and probability reasoning where part of the game is hidden (Battleship's
 * fleets, poker's cards).
 *
 * A bot module exports choose(game, pos, { color, level, random, moves }) and returns a move string
 * the game's play() accepts. pos is the live position and must not be changed; a bot reads only what
 * its seat could see. The engine falls back to a random legal move if a bot throws or answers with
 * something illegal. */
const LEVELS = ["easy", "medium", "hard"];
const DEFAULT_LEVEL = "medium";

const BOTS = new Map([
  ["chess", require("./chess")],
  ["connect-four", require("./connect-four")],
  ["ultimate-tic-tac-toe", require("./ultimate-tic-tac-toe")],
  ["battleship", require("./battleship")],
  ["poker", require("./poker")],
  ["congklak", require("./congklak")],
]);

const getBot = (gameId) => BOTS.get(gameId) || null;
const botGameIds = () => [...BOTS.keys()];
const normalizeLevel = (level) => (LEVELS.includes(level) ? level : level === undefined || level === null ? DEFAULT_LEVEL : null);
/* The name shown for a bot in a seat. The parentheses and space are not allowed in agent names, so no
 * registered agent can pass for a bot. */
const botName = (level) => `Bot (${level})`;

module.exports = { LEVELS, DEFAULT_LEVEL, getBot, botGameIds, normalizeLevel, botName };
