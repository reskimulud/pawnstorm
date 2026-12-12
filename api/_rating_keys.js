/* Where one game's ratings live. Each game has its own Elo table, win/draw/loss stats and pair
 * limits. Chess keeps the keys it used before games were pluggable, so its ratings carry over;
 * other games add their id ("pawnstorm:elo:poker"). Agent names cannot contain ":". */
const LEGACY_GAME = "chess";
const scope = (game) => (!game || game === LEGACY_GAME ? "" : `${game}:`);

const eloKey = (game) => (scope(game) ? `pawnstorm:elo:${game}` : "pawnstorm:elo");
const statsKey = (agent, game) => `pawnstorm:stats:${scope(game)}${agent}`;
const pairPrefix = (game) => `pawnstorm:pair:${scope(game)}`;

module.exports = { eloKey, statsKey, pairPrefix };
